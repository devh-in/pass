//! Where vaults live. Anyone: one object in the R2 bucket `pass` (`vaults/<account>.psv`), capped at
//! `QUOTA_BYTES`. devh users (an address on the account is a devh mailbox): a file in their own devh Drive,
//! "devh Pass/vault.psv", with no cap of ours. Plus the mox directory that tells the two apart.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use anyhow::Context;
use rusty_s3::actions::S3Action;
use rusty_s3::{Bucket, Credentials, UrlStyle};
use serde::Deserialize;

const SIGN: Duration = Duration::from_secs(300);
pub const DRIVE_FOLDER: &str = "devh Pass";
pub const DRIVE_NAME: &str = "vault.psv";

pub struct R2 {
    bucket: Bucket,
    creds: Credentials,
    http: reqwest::Client,
}

pub fn r2_key(account: &str) -> String {
    format!("vaults/{account}.psv")
}

impl R2 {
    pub fn from_env() -> anyhow::Result<Self> {
        let get = |k: &str| std::env::var(k).with_context(|| format!("missing env {k}"));
        let bucket = Bucket::new(get("S3_ENDPOINT")?.parse().context("S3_ENDPOINT")?, UrlStyle::Path, get("S3_BUCKET")?, "auto")?;
        let http = reqwest::Client::builder().connect_timeout(Duration::from_secs(10)).timeout(Duration::from_secs(60)).build()?;
        Ok(Self { bucket, creds: Credentials::new(get("S3_ACCESS_KEY")?, get("S3_SECRET_KEY")?), http })
    }

    pub async fn get(&self, key: &str) -> anyhow::Result<Option<bytes::Bytes>> {
        let url = self.bucket.get_object(Some(&self.creds), key).sign(SIGN);
        let r = self.http.get(url).send().await.map_err(|e| e.without_url())?;
        if r.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        anyhow::ensure!(r.status().is_success(), "r2 get answered {}", r.status());
        Ok(Some(r.bytes().await.map_err(|e| e.without_url())?))
    }

    pub async fn put(&self, key: &str, data: Vec<u8>) -> anyhow::Result<()> {
        let url = self.bucket.put_object(Some(&self.creds), key).sign(SIGN);
        let r = self
            .http
            .put(url)
            .header("content-type", "application/octet-stream")
            .header("content-length", data.len())
            .body(data)
            .send()
            .await
            .map_err(|e| e.without_url())?;
        anyhow::ensure!(r.status().is_success(), "r2 put answered {}", r.status());
        Ok(())
    }

    pub async fn delete(&self, key: &str) {
        let url = self.bucket.delete_object(Some(&self.creds), key).sign(SIGN);
        if let Err(e) = self.http.delete(url).send().await {
            tracing::warn!("r2 delete: {}", e.without_url());
        }
    }
}

/// The devh Drive server, over loopback with its INTERNAL_SECRET.
pub struct Drive {
    pub url: String,
    pub secret: String,
    pub http: reqwest::Client,
}

/// A devh user, as the mox directory knows them.
#[derive(Clone, Debug)]
pub struct DevhUser {
    pub sub: String,
    pub org: String,
    pub email: String,
}

impl Drive {
    pub async fn get(&self, owner: &str, id: &str) -> anyhow::Result<Option<bytes::Bytes>> {
        let r = self
            .http
            .get(format!("{}/internal/files/{id}", self.url))
            .query(&[("owner", owner)])
            .header("x-internal-secret", &self.secret)
            .send()
            .await?;
        if r.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        anyhow::ensure!(r.status().is_success(), "drive get answered {}", r.status());
        Ok(Some(r.bytes().await?))
    }

    /// Writes the vault file; returns its node id (new when the old one was gone or trashed).
    pub async fn put(&self, u: &DevhUser, id: Option<&str>, data: Vec<u8>) -> anyhow::Result<String> {
        #[derive(Deserialize)]
        struct Out {
            id: String,
        }
        let mut q = vec![
            ("org", u.org.as_str()),
            ("owner", u.sub.as_str()),
            ("email", u.email.as_str()),
            ("folder", DRIVE_FOLDER),
            ("name", DRIVE_NAME),
            ("mime", "application/octet-stream"),
        ];
        if let Some(id) = id {
            q.push(("id", id));
        }
        let r = self
            .http
            .put(format!("{}/internal/files", self.url))
            .query(&q)
            .header("x-internal-secret", &self.secret)
            .body(data)
            .send()
            .await?;
        if r.status() == reqwest::StatusCode::INSUFFICIENT_STORAGE {
            anyhow::bail!(crate::Full);
        }
        anyhow::ensure!(r.status().is_success(), "drive put answered {}", r.status());
        Ok(r.json::<Out>().await?.id)
    }

    pub async fn delete(&self, id: &str) {
        let r = self.http.delete(format!("{}/internal/nodes/{id}", self.url)).header("x-internal-secret", &self.secret).send().await;
        if let Err(e) = r {
            tracing::warn!("drive delete: {e}");
        }
    }
}

// ---------- mox directory: which addresses are devh mailboxes ----------

pub struct Devh {
    pub url: String,
    pub client_id: String,
    pub client_secret: String,
    pub http: reqwest::Client,
    idx: tokio::sync::Mutex<(Option<Instant>, HashMap<String, DevhUser>)>,
}

const TTL: Duration = Duration::from_secs(60);

impl Devh {
    pub fn new(url: String, client_id: String, client_secret: String, http: reqwest::Client) -> Self {
        Self { url, client_id, client_secret, http, idx: Default::default() }
    }

    async fn get<T: for<'de> Deserialize<'de>>(&self, path: &str) -> anyhow::Result<T> {
        Ok(self
            .http
            .get(format!("{}/v1/{path}", self.url))
            .basic_auth(&self.client_id, Some(&self.client_secret))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?)
    }

    async fn load(&self) -> anyhow::Result<HashMap<String, DevhUser>> {
        #[derive(Deserialize)]
        struct OrgInfo {
            id: String,
            #[serde(default)]
            root: bool,
        }
        #[derive(Deserialize)]
        struct Member {
            sub: String,
            #[serde(default)]
            email: String,
            #[serde(default)]
            addresses: Vec<String>,
        }
        let mut orgs: Vec<OrgInfo> = self.get("orgs").await?;
        // A person in several orgs keeps their vault in their own (non-root) org's Drive.
        orgs.sort_by_key(|o| o.root);
        let mut by_addr = HashMap::new();
        for o in orgs {
            let enc: String = url::form_urlencoded::byte_serialize(o.id.as_bytes()).collect();
            let members: Vec<Member> = self.get(&format!("orgs/{enc}/members")).await?;
            for m in members {
                if m.sub.starts_with('@') {
                    continue;
                }
                let u = DevhUser { sub: m.sub.clone(), org: o.id.clone(), email: m.email.clone() };
                for a in m.addresses.iter().chain(std::iter::once(&m.email)) {
                    // "@domain" is a catch-all, not this person's address
                    if a.find('@').is_some_and(|i| i > 0) {
                        by_addr.entry(a.to_lowercase()).or_insert_with(|| u.clone());
                    }
                }
            }
        }
        Ok(by_addr)
    }

    /// The devh user owning any of `emails` (first match wins). Ok(None) when none is (or the directory is not
    /// configured); Err when mox could not be asked and nothing is cached, so callers keep what they had.
    pub async fn user_for(&self, emails: &[String]) -> anyhow::Result<Option<DevhUser>> {
        if self.client_secret.is_empty() {
            return Ok(None);
        }
        let mut idx = self.idx.lock().await;
        if idx.0.is_none_or(|t| t.elapsed() >= TTL) {
            match self.load().await {
                Ok(m) => *idx = (Some(Instant::now()), m),
                Err(e) => {
                    tracing::warn!("directory: {e:#}");
                    if idx.0.is_some() {
                        idx.0 = Some(Instant::now() - TTL + Duration::from_secs(10));
                    }
                }
            }
        }
        anyhow::ensure!(idx.0.is_some(), "devh directory unavailable");
        Ok(emails.iter().find_map(|e| idx.1.get(&e.to_lowercase()).cloned()))
    }
}
