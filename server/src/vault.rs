//! Push and pull of encrypted records. Revisions only go up, also across a reset, so a device that last saw
//! revision N can always ask for "everything after N".

use std::collections::HashMap;

use axum::body::Bytes;
use axum::extract::{Query, State as St};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::Acct;
use crate::format::{self, Header, Keys, Record};
use crate::storage::{r2_key, DevhUser};
use crate::{now_ms, ApiError, ApiResult, State};

/// One record (an item with its photos, say) may not exceed this.
const MAX_BLOB: usize = 4 << 20;

struct Row {
    rev: i64,
    store: String,
    drive_node: String,
    drive_owner: String,
}

async fn row(st: &State, account: &str) -> ApiResult<Row> {
    let r: (i64, String, String, String) =
        sqlx::query_as("select rev, store, drive_node, drive_owner from accounts where id = ?").bind(account).fetch_one(&st.db).await?;
    Ok(Row { rev: r.0, store: r.1, drive_node: r.2, drive_owner: r.3 })
}

/// The stored vault. A missing object (never written, reset, or its Drive file deleted) is an empty vault at the
/// account's last revision, without keys: devices then upload theirs again.
async fn load(st: &State, account: &str, r: &Row) -> ApiResult<(Header, Vec<Record>)> {
    let bytes = if r.store == "drive" {
        match (&st.drive, r.drive_node.is_empty()) {
            (Some(d), false) => d.get(&r.drive_owner, &r.drive_node).await?,
            _ => None,
        }
    } else {
        st.r2.get(&r2_key(account)).await?
    };
    match bytes {
        Some(b) => {
            let (mut h, recs): (Header, Vec<Record>) = format::decode(format::STORED, &b)?;
            h.rev = h.rev.max(r.rev as u64);
            Ok((h, recs))
        }
        None => Ok((Header { rev: r.rev as u64, keys: None, full: false }, Vec::new())),
    }
}

#[derive(Deserialize)]
pub struct PullQ {
    #[serde(default)]
    since: u64,
}

/// GET /api/vault?since=N → 204 when nothing changed, else a PSV1 body with every record newer than N
/// (`full` when N was 0 or is ahead of us). `X-Pass-Rev` carries the newest revision.
pub async fn pull(St(st): St<State>, a: Acct, Query(q): Query<PullQ>) -> ApiResult<Response> {
    let r = row(&st, &a.account).await?;
    if q.since > 0 && q.since == r.rev as u64 {
        return Ok((StatusCode::NO_CONTENT, [("x-pass-rev", r.rev.to_string())]).into_response());
    }
    let (mut h, recs) = load(&st, &a.account, &r).await?;
    let full = q.since == 0 || q.since > h.rev;
    let since = if full { 0 } else { q.since };
    let out: Vec<&Record> = recs.iter().filter(|x| x.rev > since).collect();
    h.full = full;
    let body = format::encode(format::STORED, &h, &out);
    Ok((
        [(header::CONTENT_TYPE, "application/octet-stream".to_string()), (header::CACHE_CONTROL, "no-store".into()), (header::HeaderName::from_static("x-pass-rev"), h.rev.to_string())],
        body,
    )
        .into_response())
}

#[derive(Deserialize, Default)]
struct PushHeader {
    /// The vault the device holds; must match the stored one (once there is one).
    #[serde(rename = "vaultId", default)]
    vault_id: String,
    /// Sent to start the vault, or with `rekey` to change the master password.
    #[serde(default)]
    keys: Option<Keys>,
    /// The wrapped key being replaced: proves the device saw the current one.
    #[serde(default)]
    rekey: Option<String>,
}

/// POST /api/vault (PSP1 body): apply changed records. A record whose stored revision is newer than the one the
/// device based its change on is a conflict and is left alone; the device pulls it and asks the person.
pub async fn push(St(st): St<State>, a: Acct, body: Bytes) -> ApiResult<Json<Value>> {
    let (ph, incoming): (PushHeader, Vec<Record>) = format::decode(format::PUSH, &body).map_err(|e| ApiError::bad("bad_body", e.to_string()))?;
    if incoming.iter().any(|r| r.blob.len() > MAX_BLOB) {
        return Err(ApiError::Status(StatusCode::PAYLOAD_TOO_LARGE, "item_too_large", "One item is larger than 4 MB".into()));
    }
    let lock = st.lock_for(&a.account);
    let _g = lock.lock().await;
    let r = row(&st, &a.account).await?;
    let (mut h, recs) = load(&st, &a.account, &r).await?;

    match (&h.keys, &ph.keys) {
        (None, None) if incoming.is_empty() => {}
        (None, None) => return Err(ApiError::Status(StatusCode::CONFLICT, "no_vault", "Upload the vault keys first".into())),
        (None, Some(k)) => h.keys = Some(k.clone()),
        (Some(cur), _) if cur.vault_id != ph.vault_id => {
            return Err(ApiError::Status(StatusCode::CONFLICT, "other_vault", "This account holds a different vault".into()));
        }
        (Some(cur), Some(k)) if cur != k => {
            if ph.rekey.as_deref() != Some(cur.wrapped_key.as_str()) || k.vault_id != cur.vault_id {
                return Err(ApiError::Status(StatusCode::CONFLICT, "keys_changed", "The master password changed on another device".into()));
            }
            h.keys = Some(k.clone());
        }
        _ => {}
    }

    let mut by_id: HashMap<String, Record> = recs.into_iter().map(|x| (x.id.clone(), x)).collect();
    let rev = h.rev + 1;
    let mut accepted = Vec::new();
    let mut conflicts = Vec::new();
    for mut x in incoming {
        if let Some(cur) = by_id.get(&x.id) {
            if cur.rev > x.rev {
                conflicts.push(json!({"id": x.id, "rev": cur.rev}));
                continue;
            }
        }
        accepted.push(json!({"id": x.id, "rev": rev}));
        x.rev = rev;
        if x.deleted {
            x.blob = Bytes::new();
        }
        by_id.insert(x.id.clone(), x);
    }
    let keys_changed = ph.keys.is_some();
    if accepted.is_empty() && !keys_changed {
        return Ok(Json(json!({"rev": h.rev, "accepted": accepted, "conflicts": conflicts, "size": size_of(&st, &a.account).await?})));
    }
    h.rev = rev;
    h.full = false;
    let mut all: Vec<&Record> = by_id.values().collect();
    all.sort_by_key(|x| x.rev);
    let data = format::encode(format::STORED, &h, &all);
    let size = data.len() as i64;
    let quota = save(&st, &a.account, &r, data).await?;
    sqlx::query("update accounts set rev = ?, size = ? where id = ?").bind(rev as i64).bind(size).bind(&a.account).execute(&st.db).await?;
    Ok(Json(json!({"rev": rev, "accepted": accepted, "conflicts": conflicts, "size": size, "quota": quota})))
}

async fn size_of(st: &State, account: &str) -> ApiResult<i64> {
    Ok(sqlx::query_as::<_, (i64,)>("select size from accounts where id = ?").bind(account).fetch_one(&st.db).await?.0)
}

/// Writes the vault where it belongs now: the person's Drive when an address of theirs is a devh mailbox, else R2
/// (within the quota). Moves it when that changed. Returns the quota that applies (None = no cap).
async fn save(st: &State, account: &str, r: &Row, data: Vec<u8>) -> ApiResult<Option<u64>> {
    let emails = crate::auth::emails(st, account).await?;
    let devh: Option<DevhUser> = match (&st.drive, st.devh.user_for(&emails).await) {
        (None, _) => None,
        (Some(_), Ok(u)) => u,
        // mox didn't answer: keep the vault where it is
        (Some(_), Err(e)) if r.store == "drive" => {
            tracing::warn!("{e:#}");
            return Err(ApiError::Status(StatusCode::SERVICE_UNAVAILABLE, "try_again", "Try again in a minute".into()));
        }
        (Some(_), Err(_)) => None,
    };
    match devh {
        Some(u) => {
            let drive = st.drive.as_ref().unwrap();
            let same_owner = r.store == "drive" && r.drive_owner == u.sub && !r.drive_node.is_empty();
            let node = drive.put(&u, same_owner.then_some(r.drive_node.as_str()), data).await?;
            sqlx::query("update accounts set store = 'drive', drive_node = ?, drive_owner = ? where id = ?").bind(&node).bind(&u.sub).bind(account).execute(&st.db).await?;
            if r.store == "drive" && !same_owner && !r.drive_node.is_empty() {
                drive.delete(&r.drive_node).await;
            }
            if r.store != "drive" {
                st.r2.delete(&r2_key(account)).await;
            }
            Ok(None)
        }
        None => {
            if data.len() as u64 > st.cfg.quota {
                return Err(ApiError::Status(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "quota",
                    format!("The vault would take {} KB of the {} KB this account has", data.len() >> 10, st.cfg.quota >> 10),
                ));
            }
            st.r2.put(&r2_key(account), data).await?;
            if r.store == "drive" {
                if let (Some(d), false) = (&st.drive, r.drive_node.is_empty()) {
                    d.delete(&r.drive_node).await;
                }
                sqlx::query("update accounts set store = 'r2', drive_node = '', drive_owner = '' where id = ?").bind(account).execute(&st.db).await?;
            }
            Ok(Some(st.cfg.quota))
        }
    }
}

/// Deletes the stored vault (revisions keep counting up).
pub async fn wipe(st: &State, account: &str) -> ApiResult<()> {
    let lock = st.lock_for(account);
    let _g = lock.lock().await;
    let r = row(st, account).await?;
    if r.store == "drive" {
        if let (Some(d), false) = (&st.drive, r.drive_node.is_empty()) {
            d.delete(&r.drive_node).await;
        }
    }
    st.r2.delete(&r2_key(account)).await;
    sqlx::query("update accounts set rev = rev + 1, size = 0, store = 'r2', drive_node = '', drive_owner = '' where id = ?").bind(account).execute(&st.db).await?;
    let _ = now_ms();
    Ok(())
}

/// DELETE /api/vault: forget the stored vault (forgotten master password). Devices that still hold one can upload
/// theirs again.
pub async fn reset(St(st): St<State>, a: Acct) -> ApiResult<StatusCode> {
    wipe(&st, &a.account).await?;
    Ok(StatusCode::NO_CONTENT)
}
