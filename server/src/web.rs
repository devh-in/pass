//! Router, embedded frontend and security headers.

use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Request};
use axum::http::{header, HeaderValue, StatusCode, Uri};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::Router;
use rust_embed::RustEmbed;

use crate::{auth, ext, teams, vault, State};

#[derive(RustEmbed)]
#[folder = "../web/dist"]
#[allow_missing = true]
struct Dist;

pub fn router(st: State) -> Router {
    Router::new()
        .route("/auth/login", get(auth::login))
        .route("/auth/app", get(auth::app))
        .route("/auth/link", get(auth::link))
        .route("/auth/callback", get(auth::callback))
        .route("/auth/ext-done", get(auth::ext_done))
        .route("/auth/logout", post(auth::logout))
        .route("/api/app/token", post(auth::app_token))
        .route("/api/link-ticket", post(auth::link_ticket))
        .route("/api/me", get(auth::me))
        .route("/api/emails/{email}", delete(auth::remove_email))
        .route("/api/sessions/{id}", delete(auth::revoke))
        .route("/api/account", delete(auth::delete_account))
        .route("/api/vault", get(vault::pull).post(vault::push).delete(vault::reset))
        .route("/api/keys", get(teams::my_keys).put(teams::put_keys))
        .route("/api/keys/lookup", get(teams::lookup))
        .route("/api/collections", get(teams::list).post(teams::create))
        .route("/api/collections/{id}", axum::routing::put(teams::rename).delete(teams::remove))
        .route("/api/collections/{id}/members", get(teams::members).post(teams::add_member))
        .route("/api/collections/{id}/members/{account}", axum::routing::put(teams::set_role).delete(teams::remove_member))
        .route("/api/collections/{id}/rekey", post(teams::rekey))
        .route("/api/collections/{id}/items", get(teams::items).post(teams::push))
        .route("/api/extension", get(ext::info))
        .route("/extension/{file}", get(ext::file))
        .route("/api/{*rest}", get(api_404).post(api_404).put(api_404).patch(api_404).delete(api_404))
        .route("/healthz", get(|| async { "ok" }))
        .fallback(|uri: Uri| async move { static_file(uri.path()) })
        .layer(DefaultBodyLimit::max(32 << 20))
        .layer(middleware::from_fn(headers))
        .with_state(st)
}

async fn api_404() -> crate::ApiError {
    crate::ApiError::not_found()
}

async fn headers(req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        // wasm-unsafe-eval: Argon2id runs as WebAssembly. Website icons come from the icon service.
        HeaderValue::from_static(
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://icons.duckduckgo.com https://profile.devh.in; connect-src 'self' https://profile.devh.in https://api.pwnedpasswords.com; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        ),
    );
    res
}

fn static_file(path: &str) -> Response {
    let p = path.trim_start_matches('/');
    let (file, name) = match Dist::get(p) {
        Some(f) if !p.is_empty() => (f, p.to_string()),
        _ => match Dist::get("index.html") {
            Some(f) => (f, "index.html".into()),
            None => return (StatusCode::NOT_FOUND, "web not built").into_response(),
        },
    };
    let mime = mime_guess::from_path(&name).first_or_octet_stream();
    let cache = if name.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
    Response::builder()
        .header(header::CONTENT_TYPE, mime.as_ref())
        .header(header::CACHE_CONTROL, cache)
        .body(Body::from(file.data.into_owned()))
        .unwrap()
}
