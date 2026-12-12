//! devh Pass (pass.devh.in): end-to-end encrypted sync for the SexyWallet vault, for anyone.
//!
//! People sign in with devh Verify (any email they own; one account can hold several). Devices push and
//! pull single encrypted records; the server only orders them and stores the vault object: in the R2 bucket
//! (capped per account) or, for devh users, in their own devh Drive (no cap). The master password and keys
//! never reach this server.

mod auth;
mod ext;
mod format;
mod storage;
mod teams;
mod vault;
mod web;

use std::collections::HashMap;
use std::sync::Arc;

use anyhow::Context;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::SqlitePool;

pub struct Config {
    pub listen: String,
    pub public_url: String,
    pub verify_url: String,
    /// Where the server itself calls Verify (loopback on the devh box: Cloudflare challenges server traffic).
    pub verify_api: String,
    pub verify_client_id: String,
    pub verify_client_secret: String,
    /// Bytes a vault may take in R2. devh users (stored in their Drive) have no cap.
    pub quota: u64,
    /// Where the app is sent back after signing in.
    pub app_redirect: String,
}

pub struct Inner {
    pub cfg: Config,
    pub db: SqlitePool,
    pub r2: storage::R2,
    pub drive: Option<storage::Drive>,
    pub devh: storage::Devh,
    pub http: reqwest::Client,
    /// One writer per account at a time.
    pub locks: std::sync::Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// Console's Pass rule per account: (allowed, checked at ms).
    pub allowed: std::sync::Mutex<HashMap<String, (bool, i64)>>,
}

pub type State = Arc<Inner>;

impl Inner {
    pub fn lock_for(&self, account: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut m = self.locks.lock().unwrap();
        if m.len() > 10_000 {
            m.retain(|_, v| Arc::strong_count(v) > 1);
        }
        m.entry(account.to_string()).or_default().clone()
    }
}

/// Drive said the shared pool is full.
#[derive(Debug)]
pub struct Full;
impl std::fmt::Display for Full {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("storage full")
    }
}
impl std::error::Error for Full {}

#[derive(Debug)]
pub enum ApiError {
    Status(StatusCode, &'static str, String),
    Internal(anyhow::Error),
}

impl ApiError {
    pub fn bad(code: &'static str, msg: impl Into<String>) -> Self {
        Self::Status(StatusCode::BAD_REQUEST, code, msg.into())
    }
    pub fn not_found() -> Self {
        Self::Status(StatusCode::NOT_FOUND, "not_found", "Not found".into())
    }
    pub fn unauth() -> Self {
        Self::Status(StatusCode::UNAUTHORIZED, "unauthenticated", "Sign in again".into())
    }
}

impl<E: Into<anyhow::Error>> From<E> for ApiError {
    fn from(e: E) -> Self {
        Self::Internal(e.into())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        match self {
            ApiError::Status(s, code, msg) => (s, Json(json!({"error": code, "message": msg}))).into_response(),
            ApiError::Internal(e) => {
                if e.downcast_ref::<Full>().is_some() {
                    return (StatusCode::INSUFFICIENT_STORAGE, Json(json!({"error": "storage_full", "message": "devh Drive is full"}))).into_response();
                }
                tracing::error!("{e:#}");
                (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": "server_error", "message": "Something went wrong"}))).into_response()
            }
        }
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

pub fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

const SCHEMA: &str = "
create table if not exists accounts (
  id text primary key,
  created integer not null,
  rev integer not null default 0,
  size integer not null default 0,
  store text not null default 'r2',
  drive_node text not null default '',
  drive_owner text not null default ''
);
create table if not exists emails (
  email text primary key,
  account text not null,
  added integer not null,
  via text not null default ''
);
create index if not exists emails_account on emails(account);
create table if not exists sessions (
  id text primary key,
  hash text not null unique,
  account text not null,
  kind text not null,
  name text not null default '',
  created integer not null,
  seen integer not null,
  expires integer not null
);
create index if not exists sessions_account on sessions(account);
create table if not exists flows (
  state text primary key,
  mode text not null,
  account text not null default '',
  next text not null default '',
  nonce text not null default '',
  device text not null default '',
  created integer not null
);
create table if not exists app_codes (
  hash text primary key,
  account text not null,
  nonce text not null,
  device text not null,
  created integer not null
);
";

fn env_or(k: &str, d: &str) -> String {
    std::env::var(k).ok().filter(|v| !v.is_empty()).unwrap_or_else(|| d.to_string())
}

fn load_env_file() {
    let path = env_or("DEVH_PASS_ENV", "/etc/devh-pass/env");
    if let Ok(text) = std::fs::read_to_string(&path) {
        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if let Some((k, v)) = line.split_once('=') {
                if std::env::var_os(k.trim()).is_none() {
                    // SAFETY: single-threaded at start-up
                    unsafe { std::env::set_var(k.trim(), v.trim().trim_matches('"')) };
                }
            }
        }
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    load_env_file();
    tracing_subscriber::fmt().with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into())).init();

    let cfg = Config {
        listen: env_or("LISTEN", "127.0.0.1:18103"),
        public_url: env_or("PUBLIC_URL", "https://pass.devh.in").trim_end_matches('/').to_string(),
        verify_url: env_or("VERIFY_URL", "https://verify.devh.in").trim_end_matches('/').to_string(),
        verify_api: env_or("VERIFY_API", &env_or("VERIFY_URL", "https://verify.devh.in")).trim_end_matches('/').to_string(),
        verify_client_id: std::env::var("VERIFY_CLIENT_ID").context("VERIFY_CLIENT_ID")?,
        verify_client_secret: std::env::var("VERIFY_CLIENT_SECRET").context("VERIFY_CLIENT_SECRET")?,
        quota: env_or("QUOTA_BYTES", &(1u64 << 20).to_string()).parse().context("QUOTA_BYTES")?,
        app_redirect: env_or("APP_REDIRECT", "sexywallet://pass/callback"),
    };
    let db_path = env_or("DB_PATH", "/var/lib/devh-pass/pass.db");
    let db = SqlitePoolOptions::new()
        .max_connections(8)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(&db_path)
                .create_if_missing(true)
                .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
                .busy_timeout(std::time::Duration::from_secs(5)),
        )
        .await
        .with_context(|| format!("open {db_path}"))?;
    sqlx::raw_sql(SCHEMA).execute(&db).await?;
    sqlx::raw_sql(teams::SCHEMA).execute(&db).await?;

    let http = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(60))
        .build()?;
    let drive = match std::env::var("DRIVE_INTERNAL_SECRET").ok().filter(|s| !s.is_empty()) {
        Some(secret) => Some(storage::Drive { url: env_or("DRIVE_URL", "http://127.0.0.1:18097").trim_end_matches('/').to_string(), secret, http: http.clone() }),
        None => None,
    };
    let devh = storage::Devh::new(
        env_or("DEVH_URL", "https://mail.devh.in/webmail/devh").trim_end_matches('/').to_string(),
        env_or("DEVH_CLIENT_ID", "pass"),
        // without Drive there is nowhere to put devh users' vaults, so treat everyone alike
        if drive.is_some() { env_or("DEVH_CLIENT_SECRET", "") } else { String::new() },
        http.clone(),
    );
    let st: State = Arc::new(Inner { r2: storage::R2::from_env()?, cfg, db, drive, devh, http, locks: Default::default(), allowed: Default::default() });

    auth::spawn_janitor(st.clone());
    let listener = tokio::net::TcpListener::bind(&st.cfg.listen).await?;
    tracing::info!("devh pass on {}", st.cfg.listen);
    axum::serve(listener, web::router(st)).await?;
    Ok(())
}
