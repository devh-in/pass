//! Signing in with devh Verify, accounts with several addresses, and sessions.
//!
//! - Web: `GET /auth/login` → Verify → `/auth/callback` → cookie `pass_sid` (30 days, sliding).
//! - App: the app opens `GET /auth/app?nonce=…&device=…` in a browser tab → Verify → `/auth/callback` → redirect to
//!   `sexywallet://pass/callback?code=…`; the app trades the code (with its nonce) at `POST /api/app/token` for a
//!   bearer token (a year, sliding).
//! - Another address: `GET /auth/link` (web) or `/auth/link?ticket=…` (app, from `POST /api/link-ticket`) → Verify →
//!   the address joins the account. An address that already has its own account is folded in when one of the two
//!   vaults is empty; two non-empty vaults are never merged here (devices do that, they hold the keys).

use axum::extract::{FromRequestParts, Path, Query, State as St};
use axum::http::request::Parts;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Redirect, Response};
use axum::Json;
use base64::Engine;
use rand::RngCore;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::{now_ms, ApiError, ApiResult, State};

pub const COOKIE: &str = "pass_sid";
/// Ties a Verify round trip to the browser that started it: /auth/callback only acts on a `state`
/// this browser holds. Without it, someone could start a flow (say, linking an address to their
/// account) and get another person to finish it at Verify.
const FLOW_COOKIE: &str = "pass_flow";
const WEB_DAYS: i64 = 30;
const APP_DAYS: i64 = 365;
const FLOW_MS: i64 = 15 * 60_000;
const CODE_MS: i64 = 2 * 60_000;
pub const MAX_EMAILS: i64 = 10;

pub fn random(n: usize) -> String {
    let mut b = vec![0u8; n];
    rand::thread_rng().fill_bytes(&mut b);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}

pub fn hash(s: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(s.as_bytes()))
}

fn day(n: i64) -> i64 {
    n * 86_400_000
}

/// The signed-in account, from the cookie (web) or `Authorization: Bearer` (app).
pub struct Acct {
    pub account: String,
    pub session: String,
    pub bearer: bool,
}

fn cookie<'a>(h: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let prefix = format!("{name}=");
    h.get_all(header::COOKIE).iter().filter_map(|v| v.to_str().ok()).flat_map(|c| c.split(';')).find_map(|kv| kv.trim().strip_prefix(prefix.as_str()))
}

fn flow_cookie(st: &State, state: &str, max_age: i64) -> HeaderValue {
    let secure = if st.cfg.public_url.starts_with("https://") { "; Secure" } else { "" };
    HeaderValue::from_str(&format!("{FLOW_COOKIE}={state}; Path=/auth; HttpOnly; SameSite=Lax; Max-Age={max_age}{secure}")).unwrap()
}

fn token_from(parts: &Parts) -> Option<(String, bool)> {
    if let Some(t) = parts.headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")) {
        return Some((t.trim().to_string(), true));
    }
    let cookies = parts.headers.get_all(header::COOKIE);
    for c in cookies.iter().filter_map(|v| v.to_str().ok()) {
        for kv in c.split(';') {
            if let Some(v) = kv.trim().strip_prefix(&format!("{COOKIE}=")) {
                return Some((v.to_string(), false));
            }
        }
    }
    None
}

impl FromRequestParts<State> for Acct {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, st: &State) -> Result<Self, Self::Rejection> {
        let (tok, bearer) = token_from(parts).ok_or_else(ApiError::unauth)?;
        let (id, secret) = tok.split_once('.').ok_or_else(ApiError::unauth)?;
        let row: Option<(String, String, i64, i64)> =
            sqlx::query_as("select account, kind, seen, expires from sessions where id = ? and hash = ?").bind(id).bind(hash(secret)).fetch_optional(&st.db).await?;
        let Some((account, kind, seen, expires)) = row else { return Err(ApiError::unauth()) };
        let now = now_ms();
        if expires < now || (kind == "app") != bearer {
            return Err(ApiError::unauth());
        }
        // Cookie requests that change things must come from our own pages (custom header = same-origin only).
        if !bearer && parts.method != axum::http::Method::GET && parts.headers.get("x-pass").is_none() {
            return Err(ApiError::Status(StatusCode::FORBIDDEN, "csrf", "Reload the page".into()));
        }
        if now - seen > 3_600_000 {
            let life = if kind == "app" { day(APP_DAYS) } else { day(WEB_DAYS) };
            let _ = sqlx::query("update sessions set seen = ?, expires = ? where id = ?").bind(now).bind(now + life).bind(id).execute(&st.db).await;
        }
        if !account_allowed(st, &account).await {
            return Err(ApiError::Status(StatusCode::FORBIDDEN, "app_disabled", "Your workspace has turned Pass off for you".into()));
        }
        Ok(Acct { account, session: id.to_string(), bearer })
    }
}

/// Whether the workspace of `email` (if it is a devh workspace account) allows Pass,
/// per the Console's app rules. Allowed when the Console isn't configured or can't be reached.
async fn email_allowed(st: &State, email: &str) -> bool {
    let secret = std::env::var("DEVH_CONSOLE_SECRET").unwrap_or_default();
    if secret.is_empty() {
        return true;
    }
    let url = std::env::var("DEVH_CONSOLE_URL").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "http://127.0.0.1:18106".into());
    let r = st
        .http
        .get(format!("{url}/internal/policy_email"))
        .query(&[("app", "pass"), ("email", email)])
        .header("x-internal-secret", secret)
        .timeout(std::time::Duration::from_secs(5))
        .send()
        .await;
    match r {
        Ok(r) if r.status().is_success() => r.json::<Value>().await.ok().and_then(|v| v["enabled"].as_bool()).unwrap_or(true),
        Ok(r) => {
            tracing::warn!("console policy: {}", r.status());
            true
        }
        Err(e) => {
            tracing::warn!("console policy: {e}");
            true
        }
    }
}

/// `email_allowed` for every address of an account, cached for a minute.
async fn account_allowed(st: &State, account: &str) -> bool {
    let now = now_ms();
    if let Some((ok, at)) = st.allowed.lock().unwrap().get(account).copied() {
        if now - at < 60_000 {
            return ok;
        }
    }
    let mut ok = true;
    for e in emails(st, account).await.unwrap_or_default() {
        if !email_allowed(st, &e).await {
            ok = false;
            break;
        }
    }
    let mut m = st.allowed.lock().unwrap();
    if m.len() > 10_000 {
        m.clear();
    }
    m.insert(account.to_string(), (ok, now));
    ok
}

async fn new_session(st: &State, account: &str, kind: &str, name: &str) -> ApiResult<String> {
    let id = random(9);
    let secret = random(32);
    let now = now_ms();
    let life = if kind == "app" { day(APP_DAYS) } else { day(WEB_DAYS) };
    sqlx::query("insert into sessions (id, hash, account, kind, name, created, seen, expires) values (?,?,?,?,?,?,?,?)")
        .bind(&id)
        .bind(hash(&secret))
        .bind(account)
        .bind(kind)
        .bind(name.chars().take(80).collect::<String>())
        .bind(now)
        .bind(now)
        .bind(now + life)
        .execute(&st.db)
        .await?;
    Ok(format!("{id}.{secret}"))
}

fn session_cookie(st: &State, token: &str, max_age: i64) -> HeaderValue {
    let secure = if st.cfg.public_url.starts_with("https://") { "; Secure" } else { "" };
    HeaderValue::from_str(&format!("{COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{secure}")).unwrap()
}

/// The account for `email`, made on first sign-in.
async fn account_for(st: &State, email: &str, via: &str) -> ApiResult<String> {
    if let Some((a,)) = sqlx::query_as::<_, (String,)>("select account from emails where email = ?").bind(email).fetch_optional(&st.db).await? {
        return Ok(a);
    }
    let id = random(12);
    let now = now_ms();
    let mut tx = st.db.begin().await?;
    sqlx::query("insert into accounts (id, created) values (?, ?)").bind(&id).bind(now).execute(&mut *tx).await?;
    sqlx::query("insert into emails (email, account, added, via) values (?,?,?,?)").bind(email).bind(&id).bind(now).bind(via).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(id)
}

// ---------- the Verify round trip ----------

fn safe_next(n: &str) -> String {
    if n.starts_with('/') && !n.starts_with("//") && !n.contains('\\') { n.to_string() } else { "/".into() }
}

async fn start_flow(st: &State, mode: &str, account: &str, next: &str, nonce: &str, device: &str) -> ApiResult<Response> {
    let state = random(24);
    sqlx::query("insert into flows (state, mode, account, next, nonce, device, created) values (?,?,?,?,?,?,?)")
        .bind(&state)
        .bind(mode)
        .bind(account)
        .bind(next)
        .bind(nonce)
        .bind(device)
        .bind(now_ms())
        .execute(&st.db)
        .await?;
    let mut u = url::Url::parse(&format!("{}/authorize", st.cfg.verify_url))?;
    u.query_pairs_mut()
        .append_pair("client_id", &st.cfg.verify_client_id)
        .append_pair("redirect_uri", &format!("{}/auth/callback", st.cfg.public_url))
        .append_pair("state", &state);
    let mut resp = Redirect::to(u.as_str()).into_response();
    resp.headers_mut().append(header::SET_COOKIE, flow_cookie(st, &state, FLOW_MS / 1000));
    resp.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(resp)
}

#[derive(Deserialize)]
pub struct LoginQ {
    #[serde(default)]
    next: String,
}

/// GET /auth/login?next=/
pub async fn login(St(st): St<State>, Query(q): Query<LoginQ>) -> ApiResult<Response> {
    start_flow(&st, "web", "", &safe_next(&q.next), "", "").await
}

#[derive(Deserialize)]
pub struct AppQ {
    nonce: String,
    #[serde(default)]
    device: String,
    /// "ext": the browser extension, which watches for /auth/ext-done in the tab instead of an app link;
    /// "pass": the public app (DevH Password Manager), whose link is devhpass://; empty: SexyWallet.
    #[serde(default)]
    to: String,
}

/// Which app a sign-in goes back to: "pass" or "" (SexyWallet).
fn app_of(s: &str) -> &'static str {
    if s == "pass" { "pass" } else { "" }
}

/// GET /auth/app?nonce&device: sign-in for the phone app, which gets its code back at APP_REDIRECT.
pub async fn app(St(st): St<State>, Query(q): Query<AppQ>) -> ApiResult<Response> {
    if q.nonce.len() < 16 || q.nonce.len() > 100 {
        return Err(ApiError::bad("nonce", "Missing nonce"));
    }
    let to = if q.to == "ext" { "ext" } else { app_of(&q.to) };
    start_flow(&st, "app", "", to, &hash(&q.nonce), &q.device).await
}

/// GET /auth/ext-done: where the extension's sign-in tab lands; the extension reads the code and closes the tab.
pub async fn ext_done() -> Response {
    let mut r = axum::response::Html(
        "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>devh Pass</title>\
         <body style='font:16px system-ui;display:grid;place-items:center;height:90vh;color:#888'>Signed in to devh Pass. You can close this tab.</body>",
    )
    .into_response();
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

#[derive(Deserialize)]
pub struct LinkQ {
    #[serde(default)]
    ticket: String,
}

/// GET /auth/link[?ticket]: add another address to the signed-in account.
pub async fn link(St(st): St<State>, h: HeaderMap, Query(q): Query<LinkQ>) -> ApiResult<Response> {
    if !q.ticket.is_empty() {
        // a one-time ticket the app made with its bearer token (the browser tab has no cookie)
        let row: Option<(String, String, i64)> =
            sqlx::query_as("select account, next, created from flows where state = ? and mode = 'ticket'").bind(hash(&q.ticket)).fetch_optional(&st.db).await?;
        sqlx::query("delete from flows where state = ?").bind(hash(&q.ticket)).execute(&st.db).await?;
        let Some((account, app, created)) = row.filter(|r| now_ms() - r.2 < FLOW_MS) else {
            return Ok(Redirect::to("/?error=expired").into_response());
        };
        let _ = created;
        return start_flow(&st, "link-app", &account, app_of(&app), "", "").await;
    }
    let mut parts = axum::http::Request::builder().uri("/auth/link").body(()).unwrap().into_parts().0;
    parts.headers = h;
    match Acct::from_request_parts(&mut parts, &st).await {
        Ok(a) => start_flow(&st, "link", &a.account, "/settings", "", "").await,
        Err(_) => Ok(Redirect::to("/auth/login?next=%2Fsettings").into_response()),
    }
}

#[derive(Deserialize)]
pub struct TicketQ {
    #[serde(default)]
    app: String,
}

/// POST /api/link-ticket[?app=pass] (app): a one-time ticket to open /auth/link in a browser tab.
pub async fn link_ticket(St(st): St<State>, a: Acct, Query(q): Query<TicketQ>) -> ApiResult<Json<Value>> {
    let t = random(24);
    sqlx::query("insert into flows (state, mode, account, next, created) values (?, 'ticket', ?, ?, ?)")
        .bind(hash(&t))
        .bind(&a.account)
        .bind(app_of(&q.app))
        .bind(now_ms())
        .execute(&st.db)
        .await?;
    Ok(Json(json!({"url": format!("{}/auth/link?ticket={t}", st.cfg.public_url)})))
}

#[derive(Deserialize)]
pub struct CallbackQ {
    #[serde(default)]
    code: String,
    #[serde(default)]
    state: String,
    #[serde(default)]
    error: String,
}

#[derive(Deserialize)]
struct Verified {
    email: String,
    #[serde(default)]
    email_verified: bool,
    #[serde(default)]
    via: String,
}

/// GET /auth/callback?code&state (from Verify)
pub async fn callback(St(st): St<State>, h: HeaderMap, Query(q): Query<CallbackQ>) -> ApiResult<Response> {
    let mut resp = callback_inner(&st, &h, &q).await?;
    resp.headers_mut().append(header::SET_COOKIE, flow_cookie(&st, "", 0));
    Ok(resp)
}

async fn callback_inner(st: &State, h: &HeaderMap, q: &CallbackQ) -> ApiResult<Response> {
    let st = st.clone();
    // Only the browser that started this sign-in may finish it.
    if q.state.is_empty() || cookie(h, FLOW_COOKIE) != Some(q.state.as_str()) {
        return Ok(Redirect::to("/?error=expired").into_response());
    }
    let flow: Option<(String, String, String, String, String, i64)> =
        sqlx::query_as("select mode, account, next, nonce, device, created from flows where state = ? and mode != 'ticket'").bind(&q.state).fetch_optional(&st.db).await?;
    sqlx::query("delete from flows where state = ?").bind(&q.state).execute(&st.db).await?;
    let Some((mode, account, next, nonce, device, created)) = flow.filter(|f| now_ms() - f.5 < FLOW_MS) else {
        return Ok(Redirect::to("/?error=expired").into_response());
    };
    let _ = created;
    let fail = |e: &str| -> Response {
        if mode == "app" && next == "ext" {
            Redirect::to(&format!("{}/auth/ext-done?error={e}", st.cfg.public_url)).into_response()
        } else if mode == "app" {
            to_app(&st, &next, &format!("error={e}"), "Sign-in didn't finish")
        } else {
            Redirect::to(&format!("/?error={e}")).into_response()
        }
    };
    if !q.error.is_empty() || q.code.is_empty() {
        return Ok(fail("cancelled"));
    }
    let r = st
        .http
        .post(format!("{}/v1/token", st.cfg.verify_api))
        .json(&json!({
            "grant_type": "authorization_code",
            "code": q.code,
            "redirect_uri": format!("{}/auth/callback", st.cfg.public_url),
            "client_id": st.cfg.verify_client_id,
            "client_secret": st.cfg.verify_client_secret,
        }))
        .send()
        .await?;
    if !r.status().is_success() {
        tracing::warn!("verify token: {}", r.status());
        return Ok(fail("verify"));
    }
    let v: Verified = r.json().await?;
    let email = v.email.trim().to_lowercase();
    if !v.email_verified || email.is_empty() {
        return Ok(fail("verify"));
    }
    if (mode == "web" || mode == "app") && !email_allowed(&st, &email).await {
        return Ok(fail("app_disabled"));
    }

    match mode.as_str() {
        "web" => {
            let acc = account_for(&st, &email, &v.via).await?;
            let tok = new_session(&st, &acc, "web", "").await?;
            let mut resp = Redirect::to(&next).into_response();
            resp.headers_mut().insert(header::SET_COOKIE, session_cookie(&st, &tok, day(WEB_DAYS) / 1000));
            Ok(resp)
        }
        "app" => {
            let acc = account_for(&st, &email, &v.via).await?;
            let code = random(24);
            sqlx::query("insert into app_codes (hash, account, nonce, device, created) values (?,?,?,?,?)")
                .bind(hash(&code))
                .bind(&acc)
                .bind(&nonce)
                .bind(&device)
                .bind(now_ms())
                .execute(&st.db)
                .await?;
            if next == "ext" {
                return Ok(Redirect::to(&format!("{}/auth/ext-done?code={code}", st.cfg.public_url)).into_response());
            }
            Ok(to_app(&st, &next, &format!("code={code}"), "You're signed in"))
        }
        "link" | "link-app" => {
            if mode == "link" {
                let mut parts = axum::http::Request::builder().uri("/auth/callback").body(()).unwrap().into_parts().0;
                parts.headers = h.clone();
                match Acct::from_request_parts(&mut parts, &st).await {
                    Ok(a) if a.account == account => {}
                    _ => return Ok(Redirect::to("/settings?linked=expired").into_response()),
                }
            }
            let back = |r: &str| -> Response {
                if mode == "link-app" {
                    to_app(&st, &next, &format!("linked={r}"), "Back to the app")
                } else {
                    Redirect::to(&format!("/settings?linked={r}")).into_response()
                }
            };
            Ok(back(&add_email(&st, &account, &email, &v.via).await?))
        }
        _ => Ok(fail("expired")),
    }
}

/// Adds `email` to `account`. Returns a short outcome code for the page: ok, same, moved, both_vaults, too_many.
async fn add_email(st: &State, account: &str, email: &str, via: &str) -> ApiResult<String> {
    let owner: Option<(String,)> = sqlx::query_as("select account from emails where email = ?").bind(email).fetch_optional(&st.db).await?;
    let count: (i64,) = sqlx::query_as("select count(*) from emails where account = ?").bind(account).fetch_one(&st.db).await?;
    match owner {
        Some((o,)) if o == account => Ok("same".into()),
        Some((other,)) => {
            // Two accounts become one. Only when one of them has no vault: their keys are on devices, not here.
            let revs: Vec<(String, i64)> = sqlx::query_as("select id, rev from accounts where id in (?, ?)").bind(account).bind(&other).fetch_all(&st.db).await?;
            let rev = |id: &str| revs.iter().find(|r| r.0 == id).map(|r| r.1).unwrap_or(0);
            let (keep, drop) = match (rev(account), rev(&other)) {
                (_, 0) => (account.to_string(), other.clone()),
                (0, _) => (other.clone(), account.to_string()),
                _ => return Ok("both_vaults".into()),
            };
            let total: (i64,) = sqlx::query_as("select count(*) from emails where account in (?, ?)").bind(account).bind(&other).fetch_one(&st.db).await?;
            if total.0 > MAX_EMAILS {
                return Ok("too_many".into());
            }
            let g1 = st.lock_for(&keep);
            let _g1 = g1.lock().await;
            let g2 = st.lock_for(&drop);
            let _g2 = g2.lock().await;
            let mut tx = st.db.begin().await?;
            sqlx::query("update emails set account = ? where account = ?").bind(&keep).bind(&drop).execute(&mut *tx).await?;
            sqlx::query("update sessions set account = ? where account = ?").bind(&keep).bind(&drop).execute(&mut *tx).await?;
            sqlx::query("delete from accounts where id = ?").bind(&drop).execute(&mut *tx).await?;
            tx.commit().await?;
            // the dropped account's (empty) vault object, if any
            st.r2.delete(&crate::storage::r2_key(&drop)).await;
            // It had no vault, so no sharing keys that open anything.
            crate::teams::forget_account(st, &drop).await?;
            Ok("moved".into())
        }
        None => {
            if count.0 >= MAX_EMAILS {
                return Ok("too_many".into());
            }
            sqlx::query("insert into emails (email, account, added, via) values (?,?,?,?)").bind(email).bind(account).bind(now_ms()).bind(via).execute(&st.db).await?;
            Ok("ok".into())
        }
    }
}

#[derive(Deserialize)]
pub struct TokenBody {
    code: String,
    nonce: String,
}

/// POST /api/app/token {code, nonce} → {token, account}
pub async fn app_token(St(st): St<State>, Json(b): Json<TokenBody>) -> ApiResult<Json<Value>> {
    let row: Option<(String, String, String, i64)> =
        sqlx::query_as("select account, nonce, device, created from app_codes where hash = ?").bind(hash(&b.code)).fetch_optional(&st.db).await?;
    sqlx::query("delete from app_codes where hash = ?").bind(hash(&b.code)).execute(&st.db).await?;
    let Some((account, nonce, device, created)) = row else { return Err(ApiError::unauth()) };
    if now_ms() - created > CODE_MS || nonce != hash(&b.nonce) {
        return Err(ApiError::unauth());
    }
    let tok = new_session(&st, &account, "app", if device.is_empty() { "Phone" } else { &device }).await?;
    Ok(Json(json!({"token": tok, "account": account})))
}

/// POST /auth/logout: this session only.
pub async fn logout(St(st): St<State>, a: Acct) -> ApiResult<Response> {
    sqlx::query("delete from sessions where id = ?").bind(&a.session).execute(&st.db).await?;
    let mut resp = StatusCode::NO_CONTENT.into_response();
    if !a.bearer {
        resp.headers_mut().insert(header::SET_COOKIE, session_cookie(&st, "", 0));
    }
    Ok(resp)
}

// ---------- the account ----------

pub async fn emails(st: &State, account: &str) -> ApiResult<Vec<String>> {
    let rows: Vec<(String,)> = sqlx::query_as("select email from emails where account = ? order by added").bind(account).fetch_all(&st.db).await?;
    Ok(rows.into_iter().map(|r| r.0).collect())
}

/// GET /api/me: addresses, devices, storage.
pub async fn me(St(st): St<State>, a: Acct) -> ApiResult<Json<Value>> {
    let (rev, size, store): (i64, i64, String) = sqlx::query_as("select rev, size, store from accounts where id = ?").bind(&a.account).fetch_one(&st.db).await?;
    let em = emails(&st, &a.account).await?;
    let devh = st.devh.user_for(&em).await.unwrap_or(None).filter(|_| st.drive.is_some());
    let sessions: Vec<(String, String, String, i64, i64)> =
        sqlx::query_as("select id, kind, name, created, seen from sessions where account = ? and expires > ? order by seen desc").bind(&a.account).bind(now_ms()).fetch_all(&st.db).await?;
    Ok(Json(json!({
        "account": a.account,
        "emails": em,
        "rev": rev,
        "size": size,
        "quota": if devh.is_some() { Value::Null } else { json!(st.cfg.quota) },
        "store": if devh.is_some() || store == "drive" { "drive" } else { "pass" },
        "devh": devh.map(|u| u.email),
        "sessions": sessions.iter().map(|s| json!({"id": s.0, "kind": s.1, "name": s.2, "created": s.3, "seen": s.4, "current": s.0 == a.session})).collect::<Vec<_>>(),
    })))
}

/// DELETE /api/emails/{email}: never the last one.
pub async fn remove_email(St(st): St<State>, a: Acct, Path(email): Path<String>) -> ApiResult<StatusCode> {
    let em = emails(&st, &a.account).await?;
    let email = email.to_lowercase();
    if !em.contains(&email) {
        return Err(ApiError::not_found());
    }
    if em.len() <= 1 {
        return Err(ApiError::bad("last_email", "An account needs at least one address"));
    }
    sqlx::query("delete from emails where email = ? and account = ?").bind(&email).bind(&a.account).execute(&st.db).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// DELETE /api/sessions/{id}: sign a device out.
pub async fn revoke(St(st): St<State>, a: Acct, Path(id): Path<String>) -> ApiResult<StatusCode> {
    let r = sqlx::query("delete from sessions where id = ? and account = ?").bind(&id).bind(&a.account).execute(&st.db).await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    Ok(StatusCode::NO_CONTENT)
}

/// DELETE /api/account: the vault, every address and every session.
pub async fn delete_account(St(st): St<State>, a: Acct) -> ApiResult<Response> {
    crate::vault::wipe(&st, &a.account).await?;
    let mut tx = st.db.begin().await?;
    sqlx::query("delete from emails where account = ?").bind(&a.account).execute(&mut *tx).await?;
    sqlx::query("delete from sessions where account = ?").bind(&a.account).execute(&mut *tx).await?;
    sqlx::query("delete from accounts where id = ?").bind(&a.account).execute(&mut *tx).await?;
    tx.commit().await?;
    crate::teams::forget_account(&st, &a.account).await?;
    let mut resp = StatusCode::NO_CONTENT.into_response();
    resp.headers_mut().insert(header::SET_COOKIE, session_cookie(&st, "", 0));
    Ok(resp)
}

pub fn spawn_janitor(st: State) {
    tokio::spawn(async move {
        loop {
            let now = now_ms();
            let _ = sqlx::query("delete from sessions where expires < ?").bind(now).execute(&st.db).await;
            let _ = sqlx::query("delete from flows where created < ?").bind(now - FLOW_MS).execute(&st.db).await;
            let _ = sqlx::query("delete from app_codes where created < ?").bind(now - CODE_MS).execute(&st.db).await;
            tokio::time::sleep(std::time::Duration::from_secs(600)).await;
        }
    });
}

/// Hands a result to the Android app. Not a redirect: Chrome drops a redirect to
/// an app's scheme at the end of a form post (Verify's "Yes"), so the person
/// was left on a blank tab and a second tap found the sign-in used. This page
/// tries to open the app and has a button that always does (a tap is a gesture).
fn to_app(st: &State, app: &str, query: &str, title: &str) -> Response {
    // the plain scheme: an intent:// link naming the package sends browsers that can't see other apps
    // (Android 11+ package visibility, e.g. Firefox) to the Play Store
    let (base, name) = if app == "pass" { ("devhpass://pass/callback", "DevH Password Manager") } else { (st.cfg.app_redirect.as_str(), "SexyWallet") };
    let target = format!("{base}?{query}");
    let esc = |s: &str| s.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;");
    let html = format!(
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><meta http-equiv="refresh" content="0;url={i}"><title>devh Pass</title>
<style>body{{font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;padding:24px;box-sizing:border-box;text-align:center}}
h1{{font-size:20px;margin:0 0 8px}}p{{color:#888;margin:0 0 24px}}a.b{{display:inline-block;background:#0e7490;color:#fff;text-decoration:none;padding:14px 28px;border-radius:12px;font-weight:600}}
small{{display:block;margin-top:16px}}small a{{color:#888}}</style></head>
<body><main><h1>{t}</h1><p>Open {n} to carry on.</p><a class="b" href="{i}">Open {n}</a></main></body></html>"#,
        i = esc(&target),
        n = name,
        t = esc(title),
    );
    let mut r = axum::response::Html(html).into_response();
    r.headers_mut().insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-store"));
    r
}
