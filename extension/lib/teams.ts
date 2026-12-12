// Pass for teams, client side (see server/src/teams.rs for the model).
//  - key pair: ECDH P-256. public = raw point (65 bytes, base64); private = pkcs8 sealed by the vault key,
//    AAD "devh-pass:privkey:v1".
//  - a collection key (AES-256) is wrapped per member: ephemeral ECDH with the member's public key →
//    HKDF-SHA256(salt = ephemeral ‖ member point, info "devh-pass:wrap:v1:<collection>") → AES-GCM,
//    AAD "devh-pass:wrap:v1:<collection>:<account>". wrapped = base64(ephemeral point ‖ iv ‖ ciphertext).
//  - items: iv ‖ AES-GCM(collection key, 0x01 ‖ deflate(JSON item), AAD "devh-pass:shared:v1:<collection>:<id>").
//  - name: the same, AAD "devh-pass:shared-meta:v1:<collection>", JSON {name}.
import { b64, b64d, open, packJson, seal, unpackJson } from "./crypto"
import type { Item } from "./model"

/** What this needs of the vault engine (core.ts Engine): requests as the account, and the vault key. */
type EngineLike = { key: CryptoKey | null; api(path: string, init?: RequestInit): Promise<Response> }
let mine: { account: string; pub: Uint8Array; priv: CryptoKey } | null = null
let engine: EngineLike = { key: null, api: () => Promise.reject(new Error("Pass engine not ready")) }
export function bindEngine(e: EngineLike) {
  if (engine !== e) mine = null
  engine = e
}

const enc = new TextEncoder()
const PRIV_AAD = "devh-pass:privkey:v1"
const wrapInfo = (c: string) => `devh-pass:wrap:v1:${c}`
const itemAad = (c: string, id: string) => `devh-pass:shared:v1:${c}:${id}`
const metaAad = (c: string) => `devh-pass:shared-meta:v1:${c}`
const EC = { name: "ECDH", namedCurve: "P-256" } as const

export type Role = "owner" | "manager" | "editor" | "viewer"
export type Collection = { id: string; name: string; role: Role; gen: number; rev: number; members: number; owner: boolean; key: CryptoKey | null }
export type Member = { account: string; emails: string[]; role: Role; me: boolean; public: string | null; added: number }
export type Shared = { id: string; updated: number; item: Item }

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const r = await engine.api(path, body === undefined ? { method } : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  return (await r.json()) as T
}

function vaultKey(): CryptoKey {
  if (!engine.key) throw new Error("Unlock Pass first")
  return engine.key
}


/** This account's key pair: opened, or made and uploaded the first time. */
export async function myKeys(account: string) {
  if (mine?.account === account) return mine
  const k = await call<{ public: string | null; sealed: string | null }>("/api/keys")
  if (k.public && k.sealed) {
    try {
      const pkcs8 = await open(vaultKey(), b64d(k.sealed), PRIV_AAD)
      const priv = await crypto.subtle.importKey("pkcs8", pkcs8 as BufferSource, EC, false, ["deriveBits"])
      mine = { account, pub: b64d(k.public), priv }
      return mine
    } catch {
      // Sealed with a vault key this vault no longer has (the vault was reset): start a new pair.
      // Collections shared with the old one must be shared again.
    }
  }
  const pair = (await crypto.subtle.generateKey(EC, true, ["deriveBits"])) as CryptoKeyPair
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey))
  const sealed = await seal(vaultKey(), pkcs8, PRIV_AAD)
  await call("/api/keys", "PUT", { public: b64(pub), sealed: b64(sealed), replace: !!k.public })
  const priv = await crypto.subtle.importKey("pkcs8", pkcs8 as BufferSource, EC, false, ["deriveBits"])
  mine = { account, pub, priv }
  return mine
}

async function kek(priv: CryptoKey, theirPub: Uint8Array, salt: Uint8Array, collection: string): Promise<CryptoKey> {
  const pub = await crypto.subtle.importKey("raw", theirPub as BufferSource, EC, false, [])
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: pub }, priv, 256)
  const hk = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"])
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: enc.encode(wrapInfo(collection)) },
    hk,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  )
}

const cat = (a: Uint8Array, b: Uint8Array) => {
  const o = new Uint8Array(a.length + b.length)
  o.set(a)
  o.set(b, a.length)
  return o
}

export async function wrapFor(raw: Uint8Array, memberPub: string, collection: string, account: string): Promise<string> {
  const them = b64d(memberPub)
  const eph = (await crypto.subtle.generateKey(EC, true, ["deriveBits"])) as CryptoKeyPair
  const ephPub = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey))
  const k = await kek(eph.privateKey, them, cat(ephPub, them), collection)
  return b64(cat(ephPub, await seal(k, raw, `${wrapInfo(collection)}:${account}`)))
}

async function unwrap(wrapped: string, collection: string, account: string): Promise<CryptoKey> {
  const m = await myKeys(account)
  const w = b64d(wrapped)
  const ephPub = w.subarray(0, 65)
  const k = await kek(m.priv, ephPub, cat(ephPub, m.pub), collection)
  const raw = await open(k, w.subarray(65), `${wrapInfo(collection)}:${account}`)
  return crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"])
}

const newId = () => b64(crypto.getRandomValues(new Uint8Array(12))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "")

async function sealName(key: CryptoKey, c: string, name: string) {
  return b64(await seal(key, await packJson({ name }), metaAad(c)))
}

export async function listCollections(): Promise<{ account: string; list: Collection[] }> {
  type Row = { id: string; meta: string; role: Role; gen: number; rev: number; wrapped: string; members: number; owner: boolean }
  const r = await call<{ account: string; collections: Row[] }>("/api/collections")
  const list: Collection[] = []
  for (const c of r.collections) {
    let key: CryptoKey | null
    let name = "(can't open)"
    try {
      key = await unwrap(c.wrapped, c.id, r.account)
      name = (await unpackJson<{ name: string }>(await open(key, b64d(c.meta), metaAad(c.id)))).name
    } catch {
      key = null
    }
    list.push({ id: c.id, name, role: c.role, gen: c.gen, rev: c.rev, members: c.members, owner: c.owner, key })
  }
  return { account: r.account, list }
}

export async function createCollection(account: string, name: string) {
  const m = await myKeys(account)
  const id = newId()
  const raw = crypto.getRandomValues(new Uint8Array(32))
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"])
  await call("/api/collections", "POST", { id, meta: await sealName(key, id, name), wrapped: await wrapFor(raw, b64(m.pub), id, account) })
  return id
}

export const renameCollection = async (c: Collection, name: string) => call(`/api/collections/${c.id}`, "PUT", { meta: await sealName(c.key!, c.id, name), gen: c.gen })
export const deleteCollection = (c: Collection) => call(`/api/collections/${c.id}`, "DELETE")

export async function items(c: Collection): Promise<Shared[]> {
  const r = await call<{ items: { id: string; updated: number; deleted: boolean; blob: string }[] }>(`/api/collections/${c.id}/items?since=0`)
  const out: Shared[] = []
  for (const i of r.items) {
    if (i.deleted || !i.blob) continue
    try {
      out.push({ id: i.id, updated: i.updated, item: await unpackJson<Item>(await open(c.key!, b64d(i.blob), itemAad(c.id, i.id))) })
    } catch {
      /* sealed with a key we don't have */
    }
  }
  return out.sort((a, b) => (a.item.title ?? "").localeCompare(b.item.title ?? "", undefined, { sensitivity: "base" }))
}

export async function saveItem(c: Collection, item: Item) {
  const id = item.id || newId()
  const it = { ...item, id }
  const blob = b64(await seal(c.key!, await packJson(it), itemAad(c.id, id)))
  await call(`/api/collections/${c.id}/items`, "POST", { gen: c.gen, items: [{ id, updated: Date.now(), deleted: false, blob }] })
  return it
}

export const deleteItem = (c: Collection, id: string) =>
  call(`/api/collections/${c.id}/items`, "POST", { gen: c.gen, items: [{ id, updated: Date.now(), deleted: true }] })

export const members = async (c: Collection) => (await call<{ members: Member[] }>(`/api/collections/${c.id}/members`)).members

/** Add someone by address: their public key (the server checks the workspace's sharing rule), then the wrap. */
export async function addMember(c: Collection, email: string, role: Role) {
  const who = await call<{ account: string; public: string }>(`/api/keys/lookup?email=${encodeURIComponent(email)}`)
  // The raw collection key isn't kept: get it back through our own wrap.
  const raw = await rawKey(c)
  await call(`/api/collections/${c.id}/members`, "POST", { account: who.account, role, wrapped: await wrapFor(raw, who.public, c.id, who.account), gen: c.gen })
}

const rawCache = new Map<string, Uint8Array>()
async function rawKey(c: Collection): Promise<Uint8Array> {
  const hit = rawCache.get(`${c.id}:${c.gen}`)
  if (hit) return hit
  const r = await call<{ account: string; collections: { id: string; wrapped: string }[] }>("/api/collections")
  const row = r.collections.find((x) => x.id === c.id)
  if (!row) throw new Error("Not a member any more")
  const m = await myKeys(r.account)
  const w = b64d(row.wrapped)
  const ephPub = w.subarray(0, 65)
  const k = await kek(m.priv, ephPub, cat(ephPub, m.pub), c.id)
  const raw = await open(k, w.subarray(65), `${wrapInfo(c.id)}:${r.account}`)
  rawCache.set(`${c.id}:${c.gen}`, raw)
  return raw
}

export const setRole = (c: Collection, account: string, role: Role) => call(`/api/collections/${c.id}/members/${encodeURIComponent(account)}`, "PUT", { role })

/** Remove someone, then re-key so what they may have kept stops matching anything new. */
export async function removeMember(c: Collection, account: string, self: boolean) {
  await call(`/api/collections/${c.id}/members/${encodeURIComponent(account)}`, "DELETE")
  if (!self) await rekey(c)
}

export async function rekey(c: Collection) {
  const people = await members(c)
  const all = await items(c)
  const raw = crypto.getRandomValues(new Uint8Array(32))
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"])
  const wraps = []
  for (const p of people) {
    if (!p.public) throw new Error(`${p.emails[0] ?? p.account} has no sharing key`)
    wraps.push({ account: p.account, wrapped: await wrapFor(raw, p.public, c.id, p.account) })
  }
  const sealed = []
  for (const s of all) sealed.push({ id: s.id, updated: s.updated, deleted: false, blob: b64(await seal(key, await packJson(s.item), itemAad(c.id, s.id))) })
  await call(`/api/collections/${c.id}/rekey`, "POST", { gen: c.gen, meta: await sealName(key, c.id, c.name), members: wraps, items: sealed })
}

/**
 * Every item of every shared collection, for autofill: ids "s~<collection>~<item>", folder = the collection's name.
 * Read-only copies (changes go through the web app's Shared page).
 */
// What sharedItems last saw, for saving edits back to the right collection.
const sharedCols = new Map<string, Collection>()
const sharedOrig = new Map<string, Item>()

export async function sharedItems(): Promise<Item[]> {
  const out: Item[] = []
  const { list } = await listCollections()
  sharedCols.clear()
  sharedOrig.clear()
  for (const c of list) {
    if (!c.key) continue
    sharedCols.set(c.id, c)
    for (const s of await items(c)) {
      const id = `s~${c.id}~${s.id}`
      sharedOrig.set(id, s.item)
      out.push({ ...s.item, id, folder: c.name, favorite: false, sharedRole: c.role })
    }
  }
  return out
}

function sharedTarget(sharedId: string) {
  const [, cid, id] = sharedId.split("~")
  const c = sharedCols.get(cid)
  if (!c || !id) throw new Error("This shared collection is gone")
  if (c.role === "viewer") throw new Error("You can only view this shared collection")
  return { c, id }
}

/** Saves an edit of a shared item (id `s~<collection>~<item>`) back to its collection. */
export async function saveShared(item: Item): Promise<Item> {
  const { c, id } = sharedTarget(item.id)
  const orig = sharedOrig.get(item.id)
  const { sharedRole: _r, ...rest } = item
  const next: Item = { ...rest, id, folder: orig?.folder, favorite: orig?.favorite, updated: Date.now() }
  if (orig?.password && orig.password !== next.password) {
    next.history = [{ password: orig.password, changed: Date.now() }, ...(orig.history ?? [])].slice(0, 20)
    next.passwordChanged = Date.now()
  }
  await saveItem(c, next)
  sharedOrig.set(item.id, next)
  return { ...next, id: item.id, folder: c.name, favorite: false, sharedRole: c.role }
}

/** Deletes a shared item for everyone in the collection. */
export async function deleteShared(sharedId: string) {
  const { c, id } = sharedTarget(sharedId)
  await deleteItem(c, id)
  sharedOrig.delete(sharedId)
}
