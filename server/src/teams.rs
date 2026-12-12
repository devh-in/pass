//! Pass for teams: shared collections. End to end encrypted, like the personal vault: the server
//! only stores opaque blobs and who may fetch them.
//!
//! - Every account has a P-256 key pair. The public key is stored here in the clear; the private key
//!   is sealed by the account's vault key (so only its devices can open it).
//! - A collection has its own AES-256 key, wrapped for each member with ECDH(ephemeral, member's
//!   public key) → HKDF → AES-GCM. Items and the collection's name are sealed with that key.
//! - Roles: owner, manager (adds and removes people), editor (changes items), viewer (reads).
//! - Removing someone is followed by a re-key from a remaining manager's device (`rekey`): a new key,
//!   re-wrapped for those left, every item sealed again.
//! - Who may be added follows the workspace's Console rule for Pass sharing (anyone / workspace / team).

use axum::extract::{Path, Query, State as St};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::{emails, Acct};
use crate::{now_ms, ApiError, ApiResult, State};

pub const SCHEMA: &str = "
create table if not exists keypairs (
  account text primary key,
  public text not null,
  sealed text not null,
  updated integer not null
);
create table if not exists collections (
  id text primary key,
  owner text not null,
  meta text not null,
  gen integer not null default 1,
  rev integer not null default 0,
  created integer not null
);
create table if not exists collection_members (
  collection text not null,
  account text not null,
  role text not null,
  wrapped text not null,
  gen integer not null,
  added integer not null,
  added_by text not null,
  primary key (collection, account)
);
create index if not exists collection_members_account on collection_members(account);
create table if not exists collection_items (
  collection text not null,
  id text not null,
  rev integer not null,
  updated integer not null,
  deleted integer not null default 0,
  blob text not null,
  primary key (collection, id)
);
";

const ROLES: [&str; 4] = ["owner", "manager", "editor", "viewer"];
const MAX_BLOB: usize = 1 << 20;
const MAX_COLLECTIONS: i64 = 200;
const MAX_MEMBERS: i64 = 500;

fn forbidden(code: &'static str, msg: &str) -> ApiError {
    ApiError::Status(axum::http::StatusCode::FORBIDDEN, code, msg.into())
}

fn b64ok(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"+/=-_".contains(&b))
}

fn valid_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_~".contains(&b))
}

// ---------- key pairs ----------

pub async fn my_keys(St(st): St<State>, a: Acct) -> ApiResult<Json<Value>> {
    let r: Option<(String, String)> = sqlx::query_as("select public, sealed from keypairs where account = ?").bind(&a.account).fetch_optional(&st.db).await?;
    Ok(Json(match r {
        Some((p, s)) => json!({"public": p, "sealed": s}),
        None => json!({"public": null, "sealed": null}),
    }))
}

#[derive(Deserialize)]
pub struct KeysIn {
    public: String,
    sealed: String,
    /// Replacing an existing pair loses access to every collection shared with the old one.
    #[serde(default)]
    replace: bool,
}

pub async fn put_keys(St(st): St<State>, a: Acct, Json(k): Json<KeysIn>) -> ApiResult<Json<Value>> {
    if !b64ok(&k.public, 400) || !b64ok(&k.sealed, 2000) {
        return Err(ApiError::bad("bad_keys", "Malformed keys"));
    }
    let had: Option<(String,)> = sqlx::query_as("select public from keypairs where account = ?").bind(&a.account).fetch_optional(&st.db).await?;
    if had.is_some() && !k.replace {
        return Err(ApiError::Status(axum::http::StatusCode::CONFLICT, "keys_exist", "This account already has sharing keys".into()));
    }
    sqlx::query("insert into keypairs (account, public, sealed, updated) values (?,?,?,?) on conflict (account) do update set public = excluded.public, sealed = excluded.sealed, updated = excluded.updated")
        .bind(&a.account)
        .bind(&k.public)
        .bind(&k.sealed)
        .bind(now_ms())
        .execute(&st.db)
        .await?;
    if had.is_some() {
        // The old wraps can't be opened any more: drop them, the collections' managers add this account again.
        sqlx::query("delete from collection_members where account = ? and role != 'owner'").bind(&a.account).execute(&st.db).await?;
    }
    Ok(Json(json!({"ok": true})))
}

// ---------- sharing rule (Console) ----------

struct Who {
    dir: String,
    share: String,
    orgs: Vec<String>,
}

async fn who(st: &State, email: &str) -> Option<Who> {
    let secret = std::env::var("DEVH_CONSOLE_SECRET").unwrap_or_default();
    if secret.is_empty() {
        return None;
    }
    let url = std::env::var("DEVH_CONSOLE_URL").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "http://127.0.0.1:18106".into());
    let v: Value = st
        .http
        .get(format!("{url}/internal/policy_email"))
        .query(&[("app", "pass"), ("email", email)])
        .header("x-internal-secret", secret)
        .timeout(std::time::Duration::from_secs(5))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()?;
    Some(Who {
        dir: v["dir"].as_str().unwrap_or("").to_string(),
        share: v["share"].as_str().unwrap_or("anyone").to_string(),
        orgs: v["orgs"].as_array().map(|a| a.iter().filter_map(|o| o.as_str().map(String::from)).collect()).unwrap_or_default(),
    })
}

/// May `sharer` share with the account behind `to_email`? The strictest rule of the sharer's
/// workspace addresses applies; personal (non-workspace) accounts may share with anyone.
async fn may_share(st: &State, sharer: &str, to_account: &str) -> ApiResult<()> {
    if std::env::var("DEVH_CONSOLE_SECRET").unwrap_or_default().is_empty() {
        return Ok(());
    }
    let to_emails = emails(st, to_account).await?;
    let mut to = Vec::new();
    for e in &to_emails {
        if let Some(w) = who(st, e).await {
            to.push(w);
        }
    }
    for e in emails(st, sharer).await? {
        let Some(me) = who(st, &e).await else { continue };
        if me.dir.is_empty() {
            continue;
        }
        let ok = match me.share.as_str() {
            "anyone" => true,
            "directory" => to.iter().any(|t| t.dir == me.dir),
            _ => to.iter().any(|t| t.dir == me.dir && t.orgs.iter().any(|o| me.orgs.contains(o))),
        };
        if !ok {
            let msg = if me.share == "directory" { "Your workspace allows sharing only with its own people" } else { "Your workspace allows sharing only within your team" };
            return Err(forbidden("share_not_allowed", msg));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct LookupQ {
    email: String,
}

/// The public key of the Pass account that owns `email`, for wrapping a collection key to it.
pub async fn lookup(St(st): St<State>, a: Acct, Query(q): Query<LookupQ>) -> ApiResult<Json<Value>> {
    let email = q.email.trim().to_ascii_lowercase();
    let acct: Option<(String,)> = sqlx::query_as("select account from emails where email = ?").bind(&email).fetch_optional(&st.db).await?;
    let Some((account,)) = acct else {
        return Err(ApiError::Status(axum::http::StatusCode::NOT_FOUND, "no_pass_account", "That address has no devh Pass account yet: ask them to open Pass once".into()));
    };
    let key: Option<(String,)> = sqlx::query_as("select public from keypairs where account = ?").bind(&account).fetch_optional(&st.db).await?;
    let Some((public,)) = key else {
        return Err(ApiError::Status(axum::http::StatusCode::NOT_FOUND, "no_keys", "They need to unlock Pass once (on the web or in the app) before you can share with them".into()));
    };
    may_share(&st, &a.account, &account).await?;
    Ok(Json(json!({"account": account, "email": email, "public": public})))
}

// ---------- collections ----------

async fn role_of(st: &State, collection: &str, account: &str) -> ApiResult<String> {
    let r: Option<(String,)> =
        sqlx::query_as("select role from collection_members where collection = ? and account = ?").bind(collection).bind(account).fetch_optional(&st.db).await?;
    r.map(|r| r.0).ok_or_else(ApiError::not_found)
}

fn can_manage(role: &str) -> bool {
    role == "owner" || role == "manager"
}

pub async fn list(St(st): St<State>, a: Acct) -> ApiResult<Json<Value>> {
    let rows: Vec<(String, String, String, i64, i64, String, String, i64, i64)> = sqlx::query_as(
        "select c.id, c.owner, c.meta, c.gen, c.rev, m.role, m.wrapped, m.gen, (select count(*) from collection_members x where x.collection = c.id)
         from collections c join collection_members m on m.collection = c.id where m.account = ? order by c.created",
    )
    .bind(&a.account)
    .fetch_all(&st.db)
    .await?;
    let out: Vec<Value> = rows
        .into_iter()
        .map(|(id, owner, meta, generation, rev, role, wrapped, wgen, members)| {
            json!({"id": id, "owner": owner == a.account, "meta": meta, "gen": generation, "rev": rev, "role": role,
                   "wrapped": wrapped, "wrapped_gen": wgen, "members": members})
        })
        .collect();
    Ok(Json(json!({"account": a.account, "collections": out})))
}

#[derive(Deserialize)]
pub struct NewCollection {
    id: String,
    meta: String,
    wrapped: String,
}

pub async fn create(St(st): St<State>, a: Acct, Json(c): Json<NewCollection>) -> ApiResult<Json<Value>> {
    if !valid_id(&c.id) || !b64ok(&c.meta, 4000) || !b64ok(&c.wrapped, 1000) {
        return Err(ApiError::bad("bad_collection", "Malformed collection"));
    }
    let n: (i64,) = sqlx::query_as("select count(*) from collections where owner = ?").bind(&a.account).fetch_one(&st.db).await?;
    if n.0 >= MAX_COLLECTIONS {
        return Err(ApiError::bad("too_many", "Too many shared collections"));
    }
    let now = now_ms();
    let mut tx = st.db.begin().await?;
    let done = sqlx::query("insert into collections (id, owner, meta, gen, rev, created) values (?,?,?,1,0,?) on conflict (id) do nothing")
        .bind(&c.id)
        .bind(&a.account)
        .bind(&c.meta)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::Status(axum::http::StatusCode::CONFLICT, "exists", "That collection exists".into()));
    }
    sqlx::query("insert into collection_members (collection, account, role, wrapped, gen, added, added_by) values (?,?,'owner',?,1,?,?)")
        .bind(&c.id)
        .bind(&a.account)
        .bind(&c.wrapped)
        .bind(now)
        .bind(&a.account)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    tracing::info!(collection = %c.id, account = %a.account, "pass collection created");
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
pub struct MetaIn {
    meta: String,
    #[serde(rename = "gen")]
    generation: i64,
}

pub async fn rename(St(st): St<State>, a: Acct, Path(id): Path<String>, Json(m): Json<MetaIn>) -> ApiResult<Json<Value>> {
    if !can_manage(&role_of(&st, &id, &a.account).await?) {
        return Err(forbidden("not_manager", "Only the owner and managers can rename it"));
    }
    if !b64ok(&m.meta, 4000) {
        return Err(ApiError::bad("bad_meta", "Malformed name"));
    }
    let r = sqlx::query("update collections set meta = ? where id = ? and gen = ?").bind(&m.meta).bind(&id).bind(m.generation).execute(&st.db).await?;
    if r.rows_affected() == 0 {
        return Err(ApiError::Status(axum::http::StatusCode::CONFLICT, "stale", "The collection was re-keyed: reload".into()));
    }
    Ok(Json(json!({"ok": true})))
}

pub async fn remove(St(st): St<State>, a: Acct, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    if role_of(&st, &id, &a.account).await? != "owner" {
        return Err(forbidden("not_owner", "Only the owner can delete it"));
    }
    let mut tx = st.db.begin().await?;
    for t in ["collection_items", "collection_members"] {
        sqlx::query(&format!("delete from {t} where collection = ?")).bind(&id).execute(&mut *tx).await?;
    }
    sqlx::query("delete from collections where id = ?").bind(&id).execute(&mut *tx).await?;
    tx.commit().await?;
    tracing::info!(collection = %id, account = %a.account, "pass collection deleted");
    Ok(Json(json!({"ok": true})))
}

// ---------- members ----------

pub async fn members(St(st): St<State>, a: Acct, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    role_of(&st, &id, &a.account).await?;
    let rows: Vec<(String, String, i64, i64, String)> =
        sqlx::query_as("select account, role, gen, added, added_by from collection_members where collection = ? order by added").bind(&id).fetch_all(&st.db).await?;
    let mut out = Vec::new();
    for (account, role, generation, added, by) in rows {
        let em = emails(&st, &account).await?;
        let public: Option<(String,)> = sqlx::query_as("select public from keypairs where account = ?").bind(&account).fetch_optional(&st.db).await?;
        out.push(json!({"account": account, "emails": em, "role": role, "gen": generation, "added": added, "added_by": by,
                        "public": public.map(|p| p.0), "me": account == a.account}));
    }
    Ok(Json(json!({"members": out})))
}

#[derive(Deserialize)]
pub struct AddMember {
    account: String,
    role: String,
    wrapped: String,
    #[serde(rename = "gen")]
    generation: i64,
}

pub async fn add_member(St(st): St<State>, a: Acct, Path(id): Path<String>, Json(m): Json<AddMember>) -> ApiResult<Json<Value>> {
    let mine = role_of(&st, &id, &a.account).await?;
    if !can_manage(&mine) {
        return Err(forbidden("not_manager", "Only the owner and managers can add people"));
    }
    if !ROLES[1..].contains(&m.role.as_str()) || (m.role == "manager" && mine != "owner") {
        return Err(ApiError::bad("bad_role", "Pick editor or viewer (managers are added by the owner)"));
    }
    if !b64ok(&m.wrapped, 1000) {
        return Err(ApiError::bad("bad_wrap", "Malformed key"));
    }
    let generation: (i64,) = sqlx::query_as("select gen from collections where id = ?").bind(&id).fetch_one(&st.db).await?;
    if generation.0 != m.generation {
        return Err(ApiError::Status(axum::http::StatusCode::CONFLICT, "stale", "The collection was re-keyed: reload".into()));
    }
    let has_keys: Option<(String,)> = sqlx::query_as("select public from keypairs where account = ?").bind(&m.account).fetch_optional(&st.db).await?;
    if has_keys.is_none() {
        return Err(ApiError::bad("no_keys", "They have no sharing keys yet"));
    }
    may_share(&st, &a.account, &m.account).await?;
    let n: (i64,) = sqlx::query_as("select count(*) from collection_members where collection = ?").bind(&id).fetch_one(&st.db).await?;
    if n.0 >= MAX_MEMBERS {
        return Err(ApiError::bad("too_many", "Too many people"));
    }
    let cur: Option<(String,)> =
        sqlx::query_as("select role from collection_members where collection = ? and account = ?").bind(&id).bind(&m.account).fetch_optional(&st.db).await?;
    if cur.as_ref().is_some_and(|c| c.0 == "owner") {
        return Err(ApiError::bad("is_owner", "That's the owner"));
    }
    sqlx::query(
        "insert into collection_members (collection, account, role, wrapped, gen, added, added_by) values (?,?,?,?,?,?,?)
         on conflict (collection, account) do update set role = excluded.role, wrapped = excluded.wrapped, gen = excluded.gen",
    )
    .bind(&id)
    .bind(&m.account)
    .bind(&m.role)
    .bind(&m.wrapped)
    .bind(m.generation)
    .bind(now_ms())
    .bind(&a.account)
    .execute(&st.db)
    .await?;
    tracing::info!(collection = %id, by = %a.account, member = %m.account, role = %m.role, "pass collection member added");
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
pub struct RoleIn {
    role: String,
}

pub async fn set_role(St(st): St<State>, a: Acct, Path((id, account)): Path<(String, String)>, Json(r): Json<RoleIn>) -> ApiResult<Json<Value>> {
    let mine = role_of(&st, &id, &a.account).await?;
    let theirs = role_of(&st, &id, &account).await?;
    if !can_manage(&mine) || theirs == "owner" || ((theirs == "manager" || r.role == "manager") && mine != "owner") || !ROLES[1..].contains(&r.role.as_str()) {
        return Err(forbidden("not_allowed", "You can't change that person's role"));
    }
    sqlx::query("update collection_members set role = ? where collection = ? and account = ?").bind(&r.role).bind(&id).bind(&account).execute(&st.db).await?;
    Ok(Json(json!({"ok": true})))
}

/// Remove someone (managers), or leave (anyone but the owner). The client re-keys afterwards.
pub async fn remove_member(St(st): St<State>, a: Acct, Path((id, account)): Path<(String, String)>) -> ApiResult<Json<Value>> {
    let mine = role_of(&st, &id, &a.account).await?;
    let theirs = role_of(&st, &id, &account).await?;
    let leaving = account == a.account;
    if theirs == "owner" || !(leaving || (can_manage(&mine) && (theirs != "manager" || mine == "owner"))) {
        return Err(forbidden("not_allowed", "You can't remove that person"));
    }
    sqlx::query("delete from collection_members where collection = ? and account = ?").bind(&id).bind(&account).execute(&st.db).await?;
    tracing::info!(collection = %id, by = %a.account, member = %account, "pass collection member removed");
    Ok(Json(json!({"ok": true, "rekey": !leaving})))
}

#[derive(Deserialize)]
pub struct Wrap {
    account: String,
    wrapped: String,
}

#[derive(Deserialize)]
pub struct ItemIn {
    id: String,
    #[serde(default)]
    updated: i64,
    #[serde(default)]
    deleted: bool,
    #[serde(default)]
    blob: String,
}

#[derive(Deserialize)]
pub struct Rekey {
    /// The generation being replaced.
    #[serde(rename = "gen")]
    generation: i64,
    meta: String,
    members: Vec<Wrap>,
    items: Vec<ItemIn>,
}

/// A new collection key: every member's wrap and every item replaced at once. The set of members
/// must be exactly the current one (nobody added or dropped meanwhile).
pub async fn rekey(St(st): St<State>, a: Acct, Path(id): Path<String>, Json(k): Json<Rekey>) -> ApiResult<Json<Value>> {
    if !can_manage(&role_of(&st, &id, &a.account).await?) {
        return Err(forbidden("not_manager", "Only the owner and managers can re-key"));
    }
    let lock = st.lock_for(&format!("collection:{id}"));
    let _g = lock.lock().await;
    let mut tx = st.db.begin().await?;
    let (generation, rev): (i64, i64) = sqlx::query_as("select gen, rev from collections where id = ?").bind(&id).fetch_one(&mut *tx).await?;
    if generation != k.generation {
        return Err(ApiError::Status(axum::http::StatusCode::CONFLICT, "stale", "Someone re-keyed it already: reload".into()));
    }
    let cur: Vec<(String,)> = sqlx::query_as("select account from collection_members where collection = ?").bind(&id).fetch_all(&mut *tx).await?;
    let mut want: Vec<&str> = cur.iter().map(|c| c.0.as_str()).collect();
    let mut got: Vec<&str> = k.members.iter().map(|m| m.account.as_str()).collect();
    want.sort_unstable();
    got.sort_unstable();
    if want != got {
        return Err(ApiError::Status(axum::http::StatusCode::CONFLICT, "members_changed", "The people changed meanwhile: reload".into()));
    }
    let live: Vec<(String,)> = sqlx::query_as("select id from collection_items where collection = ? and deleted = 0").bind(&id).fetch_all(&mut *tx).await?;
    let mut live: Vec<&str> = live.iter().map(|l| l.0.as_str()).collect();
    let mut sent: Vec<&str> = k.items.iter().filter(|i| !i.deleted).map(|i| i.id.as_str()).collect();
    live.sort_unstable();
    sent.sort_unstable();
    if live != sent || !b64ok(&k.meta, 4000) || k.items.iter().any(|i| !valid_id(&i.id) || !b64ok(&i.blob, MAX_BLOB * 2)) {
        return Err(ApiError::Status(axum::http::StatusCode::CONFLICT, "items_changed", "Items changed meanwhile: reload".into()));
    }
    let ngen = generation + 1;
    let nrev = rev + 1;
    for m in &k.members {
        if !b64ok(&m.wrapped, 1000) {
            return Err(ApiError::bad("bad_wrap", "Malformed key"));
        }
        sqlx::query("update collection_members set wrapped = ?, gen = ? where collection = ? and account = ?").bind(&m.wrapped).bind(ngen).bind(&id).bind(&m.account).execute(&mut *tx).await?;
    }
    // Tombstones stay (devices that saw them must keep deleting), but their old blobs go.
    sqlx::query("update collection_items set blob = '', rev = ? where collection = ? and deleted = 1").bind(nrev).bind(&id).execute(&mut *tx).await?;
    for i in k.items.iter().filter(|i| !i.deleted) {
        sqlx::query("update collection_items set blob = ?, rev = ? where collection = ? and id = ?").bind(&i.blob).bind(nrev).bind(&id).bind(&i.id).execute(&mut *tx).await?;
    }
    sqlx::query("update collections set gen = ?, rev = ?, meta = ? where id = ?").bind(ngen).bind(nrev).bind(&k.meta).bind(&id).execute(&mut *tx).await?;
    tx.commit().await?;
    tracing::info!(collection = %id, by = %a.account, generation = ngen, "pass collection re-keyed");
    Ok(Json(json!({"ok": true, "gen": ngen, "rev": nrev})))
}

// ---------- items ----------

#[derive(Deserialize)]
pub struct SinceQ {
    #[serde(default)]
    since: i64,
}

pub async fn items(St(st): St<State>, a: Acct, Path(id): Path<String>, Query(q): Query<SinceQ>) -> ApiResult<Json<Value>> {
    role_of(&st, &id, &a.account).await?;
    let (generation, rev): (i64, i64) = sqlx::query_as("select gen, rev from collections where id = ?").bind(&id).fetch_one(&st.db).await?;
    let rows: Vec<(String, i64, i64, i64, String)> =
        sqlx::query_as("select id, rev, updated, deleted, blob from collection_items where collection = ? and rev > ? order by rev").bind(&id).bind(q.since).fetch_all(&st.db).await?;
    let out: Vec<Value> = rows.into_iter().map(|(i, r, u, d, b)| json!({"id": i, "rev": r, "updated": u, "deleted": d != 0, "blob": b})).collect();
    Ok(Json(json!({"gen": generation, "rev": rev, "items": out})))
}

#[derive(Deserialize)]
pub struct Push {
    #[serde(rename = "gen")]
    generation: i64,
    items: Vec<ItemIn>,
}

/// Write items (editors and up). Newest `updated` wins per item; the sealed blob must be for the
/// collection's current key generation.
pub async fn push(St(st): St<State>, a: Acct, Path(id): Path<String>, Json(p): Json<Push>) -> ApiResult<Json<Value>> {
    let role = role_of(&st, &id, &a.account).await?;
    if role == "viewer" {
        return Err(forbidden("read_only", "You can only view this collection"));
    }
    if p.items.len() > 500 || p.items.iter().any(|i| !valid_id(&i.id) || (!i.deleted && !b64ok(&i.blob, MAX_BLOB * 2))) {
        return Err(ApiError::bad("bad_items", "Malformed items"));
    }
    let lock = st.lock_for(&format!("collection:{id}"));
    let _g = lock.lock().await;
    let mut tx = st.db.begin().await?;
    let (generation, rev): (i64, i64) = sqlx::query_as("select gen, rev from collections where id = ?").bind(&id).fetch_one(&mut *tx).await?;
    if generation != p.generation {
        return Err(ApiError::Status(axum::http::StatusCode::CONFLICT, "stale", "The collection was re-keyed: reload".into()));
    }
    let nrev = rev + 1;
    let mut written = 0;
    for i in &p.items {
        let r = sqlx::query(
            "insert into collection_items (collection, id, rev, updated, deleted, blob) values (?,?,?,?,?,?)
             on conflict (collection, id) do update set rev = excluded.rev, updated = excluded.updated, deleted = excluded.deleted, blob = excluded.blob
             where excluded.updated >= collection_items.updated",
        )
        .bind(&id)
        .bind(&i.id)
        .bind(nrev)
        .bind(i.updated)
        .bind(i.deleted as i64)
        .bind(if i.deleted { "" } else { i.blob.as_str() })
        .execute(&mut *tx)
        .await?;
        written += r.rows_affected();
    }
    if written > 0 {
        sqlx::query("update collections set rev = ? where id = ?").bind(nrev).bind(&id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"ok": true, "rev": if written > 0 { nrev } else { rev }, "written": written})))
}

/// Everything of an account in shared collections, for account deletion: owned collections go,
/// memberships go.
pub async fn forget_account(st: &State, account: &str) -> ApiResult<()> {
    let owned: Vec<(String,)> = sqlx::query_as("select id from collections where owner = ?").bind(account).fetch_all(&st.db).await?;
    for (id,) in owned {
        for t in ["collection_items", "collection_members"] {
            sqlx::query(&format!("delete from {t} where collection = ?")).bind(&id).execute(&st.db).await?;
        }
        sqlx::query("delete from collections where id = ?").bind(&id).execute(&st.db).await?;
    }
    sqlx::query("delete from collection_members where account = ?").bind(account).execute(&st.db).await?;
    sqlx::query("delete from keypairs where account = ?").bind(account).execute(&st.db).await?;
    Ok(())
}
