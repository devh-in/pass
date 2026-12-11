//! The browser extension's downloads, from the GitHub releases of devh-in/pass (tags extension-v<version>).
//!
//! GET /api/extension: the latest release, for the /extension page and the extension's own update check.
//! GET /extension/updates.json: the Firefox update manifest for the self-distributed (AMO-signed, unlisted) build.
//! GET /extension/devh-pass-<version>.xpi: that build, served as an add-on so Firefox offers to install it.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::extract::{Path, State as S};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{ApiError, State};

const RELEASES: &str = "https://api.github.com/repos/devh-in/pass/releases?per_page=30";
const AMO: &str = "https://addons.mozilla.org/firefox/addon/devh-pass/";
const ORIGIN: &str = "https://pass.devh.in";
const FRESH: Duration = Duration::from_secs(600);

#[derive(Clone)]
struct Latest {
    version: String,
    published: String,
    notes: String,
    chrome_zip: Option<String>,
    crx: Option<String>,
    /// (version inside the signed build, GitHub download URL)
    xpi: Option<(String, String)>,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    html_url: String,
    #[serde(default)]
    published_at: Option<String>,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
}

static CACHE: Mutex<Option<(Instant, Latest)>> = Mutex::new(None);
static XPI: Mutex<Option<(String, bytes::Bytes)>> = Mutex::new(None);

async fn latest(st: &State) -> Result<Latest, ApiError> {
    if let Some((at, l)) = CACHE.lock().unwrap().as_ref() {
        if at.elapsed() < FRESH {
            return Ok(l.clone());
        }
    }
    let fetched = async {
        let rs: Vec<Release> = st
            .http
            .get(RELEASES)
            .header(header::USER_AGENT, "devh-pass")
            .header(header::ACCEPT, "application/vnd.github+json")
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let r = rs
            .into_iter()
            .find(|r| !r.draft && !r.prerelease && r.tag_name.starts_with("extension-v"))
            .ok_or_else(|| anyhow::anyhow!("no extension release"))?;
        let find = |suffix: &str| r.assets.iter().find(|a| a.name.ends_with(suffix)).map(|a| a.browser_download_url.clone());
        let xpi = r.assets.iter().find(|a| a.name.ends_with(".xpi")).and_then(|a| {
            // devh-pass-extension-<signed version>-firefox.xpi
            let v = a.name.strip_prefix("devh-pass-extension-")?.strip_suffix("-firefox.xpi")?;
            Some((v.to_string(), a.browser_download_url.clone()))
        });
        anyhow::Ok(Latest {
            version: r.tag_name.trim_start_matches("extension-v").to_string(),
            published: r.published_at.unwrap_or_default(),
            notes: r.html_url,
            chrome_zip: find("-chrome.zip"),
            crx: find("-chrome.crx"),
            xpi,
        })
    }
    .await;
    match fetched {
        Ok(l) => {
            *CACHE.lock().unwrap() = Some((Instant::now(), l.clone()));
            Ok(l)
        }
        // GitHub down or rate-limited: keep serving what we had
        Err(e) => match CACHE.lock().unwrap().as_ref() {
            Some((_, l)) => Ok(l.clone()),
            None => Err(e.into()),
        },
    }
}

fn xpi_path(v: &str) -> String {
    format!("{ORIGIN}/extension/devh-pass-{v}.xpi")
}

pub async fn info(S(st): S<State>) -> Result<Response, ApiError> {
    let l = latest(&st).await?;
    let body: Value = json!({
        "version": l.version,
        "published": l.published,
        "notes": l.notes,
        "chrome_zip": l.chrome_zip,
        "crx": l.crx,
        "xpi": l.xpi.as_ref().map(|(v, _)| xpi_path(v)),
        "amo": AMO,
    });
    Ok(([(header::CACHE_CONTROL, "public, max-age=300"), (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")], Json(body)).into_response())
}

pub async fn file(S(st): S<State>, Path(name): Path<String>) -> Result<Response, ApiError> {
    let l = latest(&st).await?;
    if name == "updates.json" {
        let updates: Vec<Value> = l.xpi.iter().map(|(v, _)| json!({"version": v, "update_link": xpi_path(v)})).collect();
        let body = json!({"addons": {"pass@devh.in": {"updates": updates}}});
        return Ok(([(header::CACHE_CONTROL, "public, max-age=300")], Json(body)).into_response());
    }
    let Some((v, url)) = l.xpi else { return Err(ApiError::not_found()) };
    if name != format!("devh-pass-{v}.xpi") {
        return Err(ApiError::not_found());
    }
    let cached = XPI.lock().unwrap().as_ref().filter(|(n, _)| *n == name).map(|(_, b)| b.clone());
    let data = match cached {
        Some(b) => b,
        None => {
            let b = st.http.get(&url).header(header::USER_AGENT, "devh-pass").send().await?.error_for_status()?.bytes().await?;
            *XPI.lock().unwrap() = Some((name.clone(), b.clone()));
            b
        }
    };
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/x-xpinstall"), (header::CACHE_CONTROL, "public, max-age=86400, immutable")],
        data,
    )
        .into_response())
}
