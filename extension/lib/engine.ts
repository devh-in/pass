// The vault, held by the background: the encrypted records (storage.local), the unlocked vault key (storage.session,
// gone when the browser closes), the decrypted items (memory), and sync with pass.devh.in.
import { browser } from "wxt/browser"
import {
  aesKey, b64, b64d, deriveMasterKey, itemAad, META_AAD, META_ID, open, packJson, seal, unpackJson, unwrapRaw, WRAP_AAD, WrongPassword,
  type Kdf,
} from "./crypto"
import { decodeVault, encodePush, type Keys, type WireRecord } from "./wire"
import type { Item, Meta } from "./model"
import { PUBLIC, type Status } from "./msg"
import { DEFAULT_SETTINGS, type Settings } from "./settings"
import { randomId } from "./b64u"
import { argon2id } from "hash-wasm"

type Rec = { rev: number; updated: number; deleted: boolean; blob: string }
type Pending = { base: number; updated: number; deleted: boolean; blob: string }
type Auth = { token: string; account: string; emails: string[]; devh?: string | null }
type VaultState = { keys: Keys | null; rev: number; recs: Record<string, Rec>; created?: boolean }

const local = browser.storage.local
const session = browser.storage.session

async function get<T>(area: typeof local, k: string): Promise<T | undefined> {
  return (await area.get(k))[k] as T | undefined
}

export class ApiErr extends Error {
  constructor(public status: number, public code: string) {
    super(code)
  }
}

class Engine {
  key: CryptoKey | null = null
  items = new Map<string, Item>()
  meta: Meta = {}
  failed = 0
  syncing = false
  error: string | null = null
  private loaded = false
  private auth: Auth | null = null
  private vault: VaultState = { keys: null, rev: 0, recs: {} }
  private pending: Record<string, Pending> = {}
  private pushTimer: ReturnType<typeof setTimeout> | null = null
  private syncP: Promise<void> | null = null
  private listeners = new Set<() => void>()
  settings: Settings = DEFAULT_SETTINGS
  lastSync = 0
  rekeyed = false
  used: Record<string, number> = {}

  onChange(f: () => void) {
    this.listeners.add(f)
  }
  private changed() {
    this.listeners.forEach((f) => f())
  }

  /** Loads what's stored; restores the unlocked key if the browser session still has it. */
  async load() {
    if (this.loaded) return
    const all = await local.get(["auth", "vault", "pending", "settings", "lastSync", "rekeyed", "used"])
    this.auth = (all.auth as Auth) ?? null
    this.vault = (all.vault as VaultState) ?? { keys: null, rev: 0, recs: {} }
    this.pending = (all.pending as Record<string, Pending>) ?? {}
    this.settings = { ...DEFAULT_SETTINGS, ...((all.settings as Partial<Settings>) ?? {}) }
    this.settings.gen = { ...DEFAULT_SETTINGS.gen, ...this.settings.gen }
    this.lastSync = (all.lastSync as number) ?? 0
    this.rekeyed = !!all.rekeyed
    this.used = (all.used as Record<string, number>) ?? {}
    this.loaded = true
    const vk = await get<string>(session, "vk")
    if (vk && this.vault.keys) {
      try {
        await this.useKey(b64d(vk), false)
      } catch {
        await session.remove("vk")
      }
    }
  }

  status(): Status {
    return {
      signedIn: !!this.auth,
      emails: this.auth?.emails ?? [],
      devh: this.auth?.devh ?? null,
      vault: this.vault.keys ? "ready" : this.auth && this.lastSync ? "none" : "unknown",
      locked: !this.key,
      hasPin: false,
      syncing: this.syncing,
      lastSync: this.lastSync,
      error: this.error,
      rekeyed: this.rekeyed,
      count: [...this.items.values()].filter((i) => !i.deletedAt).length,
    }
  }

  get signedIn() {
    return !!this.auth
  }
  get account() {
    return this.auth?.account ?? ""
  }

  async saveSettings(p: Partial<Settings>) {
    this.settings = { ...this.settings, ...p }
    await local.set({ settings: this.settings })
    this.changed()
  }

  async markUsed(id: string) {
    this.used[id] = Date.now()
    await local.set({ used: this.used })
  }

  // ---------- account ----------

  async api(path: string, init: RequestInit = {}): Promise<Response> {
    if (!this.auth) throw new ApiErr(401, "signed_out")
    const r = await fetch(PUBLIC + path, {
      ...init,
      headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${this.auth.token}` },
    })
    if (r.status === 401) {
      await this.forget()
      throw new ApiErr(401, "signed_out")
    }
    if (!r.ok && r.status !== 204) {
      let code = `http_${r.status}`
      try {
        code = ((await r.json()) as { error?: string }).error ?? code
      } catch {
        /* not json */
      }
      throw new ApiErr(r.status, code)
    }
    return r
  }

  async finishSignIn(code: string, nonce: string) {
    const r = await fetch(`${PUBLIC}/api/app/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, nonce }),
    })
    if (!r.ok) throw new Error("Sign-in expired. Try again.")
    const { token, account } = (await r.json()) as { token: string; account: string }
    if (this.auth && this.auth.account !== account) await this.forget()
    this.auth = { token, account, emails: [] }
    await local.set({ auth: this.auth })
    await this.refreshMe()
    await this.sync()
  }

  async refreshMe() {
    const me = (await (await this.api("/api/me")).json()) as { emails: string[]; devh?: string | null }
    if (this.auth) {
      this.auth.emails = me.emails
      this.auth.devh = me.devh ?? null
      await local.set({ auth: this.auth })
    }
    this.changed()
  }

  async signOut() {
    try {
      await this.api("/auth/logout", { method: "POST" })
    } catch {
      /* gone already */
    }
    await this.forget()
  }

  /** Drops the account and everything of it on this browser. */
  async forget() {
    this.auth = null
    this.vault = { keys: null, rev: 0, recs: {} }
    this.pending = {}
    this.lastSync = 0
    this.rekeyed = false
    this.used = {}
    await local.remove(["auth", "vault", "pending", "lastSync", "rekeyed", "used", "pin"])
    await this.lock()
  }

  // ---------- lock ----------

  private async useKey(raw: Uint8Array, persist: boolean) {
    const key = await aesKey(raw)
    if (persist) await session.set({ vk: b64(raw) })
    this.key = key
    await this.decryptAll()
    await this.touch()
    this.changed()
  }

  async unlock(password: string) {
    await this.load()
    if (!this.vault.keys && this.auth) await this.sync()
    const keys = this.vault.keys
    if (!keys) throw new Error("There's no vault yet")
    const raw = await unwrapRaw(password, keys.kdf, keys.wrappedKey)
    await this.useKey(raw, true)
    raw.fill(0)
    if (this.rekeyed) {
      this.rekeyed = false
      await local.remove("rekeyed")
    }
    void this.sync().catch(() => {})
  }

  /** Checks the master password without changing anything (for items that ask for it again). */
  async verify(password: string): Promise<boolean> {
    const keys = this.vault.keys
    if (!keys) return false
    try {
      ;(await unwrapRaw(password, keys.kdf, keys.wrappedKey)).fill(0)
      await session.set({ verified: Date.now() })
      return true
    } catch {
      return false
    }
  }

  async recentlyVerified(): Promise<boolean> {
    const t = (await get<number>(session, "verified")) ?? 0
    return Date.now() - t < 5 * 60_000
  }

  async lock() {
    this.key = null
    this.items.clear()
    this.meta = {}
    await session.remove(["vk", "verified"])
    this.changed()
  }

  /** The PIN record: in session storage (gone when the browser closes) or, when kept, in local storage. */
  private async pinRec(): Promise<{ area: typeof session; p: PinRec } | null> {
    const sp = await get<PinRec>(session, "pin")
    if (sp) return { area: session, p: sp }
    const lp = await get<PinRec>(local, "pin")
    return lp ? { area: local, p: lp } : null
  }

  async hasPin() {
    return !!(await this.pinRec())
  }

  /** Whether the PIN also works after the browser restarts. */
  async pinKept() {
    return (await this.pinRec())?.area === local
  }

  /** A PIN that unlocks the vault: until the browser closes, or with [keep] also after restarts
   * (like Bitwarden with "lock with master password on restart" off). */
  async setPin(pin: string | null, keep = false) {
    if (!pin) return Promise.all([session.remove("pin"), local.remove("pin")]).then(() => undefined)
    const raw = b64d((await get<string>(session, "vk")) ?? "")
    if (!raw.length) throw new Error("Unlock first")
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const k = await aesKey(await pinKey(pin, salt))
    const rec: PinRec = { salt: b64(salt), wrapped: b64(await seal(k, raw, "devh-pass:pin")), tries: 0 }
    await Promise.all([session.remove("pin"), local.remove("pin")])
    await (keep ? local : session).set({ pin: rec })
  }

  /** Moves the PIN between "until the browser closes" and "also after restarts"; no re-entry needed. */
  async keepPin(keep: boolean) {
    const r = await this.pinRec()
    if (!r || (r.area === local) === keep) return
    await r.area.remove("pin")
    await (keep ? local : session).set({ pin: r.p })
  }

  async unlockPin(pin: string) {
    const r = await this.pinRec()
    if (!r) throw new Error("No PIN set")
    const { area, p } = r
    let raw: Uint8Array
    try {
      raw = await open(await aesKey(await pinKey(pin, b64d(p.salt))), b64d(p.wrapped), "devh-pass:pin")
    } catch {
      const tries = p.tries + 1
      if (tries >= 5) {
        await area.remove("pin")
        throw new Error("Wrong PIN too many times. Use your master password.")
      }
      await area.set({ pin: { ...p, tries } })
      throw new WrongPassword()
    }
    await this.useKey(raw, true)
    raw.fill(0)
    await area.set({ pin: { ...p, tries: 0 } })
  }

  async touch() {
    await session.set({ activity: Date.now() })
  }

  async idleLockDue(): Promise<boolean> {
    if (!this.key || !this.settings.lockMinutes) return false
    const a = (await get<number>(session, "activity")) ?? 0
    return Date.now() - a > this.settings.lockMinutes * 60_000
  }

  // ---------- items ----------

  private blobOf(id: string): { blob: string; deleted: boolean } | null {
    const p = this.pending[id]
    if (p) return p
    const r = this.vault.recs[id]
    return r ?? null
  }

  private async decryptAll() {
    this.items.clear()
    this.failed = 0
    const ids = new Set([...Object.keys(this.vault.recs), ...Object.keys(this.pending)])
    await Promise.all([...ids].map((id) => this.decryptOne(id)))
  }

  private async decryptOne(id: string) {
    if (!this.key) return
    const b = this.blobOf(id)
    if (id === META_ID) {
      if (b && !b.deleted && b.blob) {
        try {
          this.meta = await unpackJson<Meta>(await open(this.key, b64d(b.blob), META_AAD))
        } catch {
          /* keep the old */
        }
      }
      return
    }
    if (id.startsWith("snap:")) return
    if (!b || b.deleted || !b.blob) {
      this.items.delete(id)
      return
    }
    try {
      const it = await unpackJson<Item>(await open(this.key, b64d(b.blob), itemAad(id)))
      this.items.set(id, { ...it, id })
    } catch {
      this.failed++
    }
  }

  async save(item: Item, opts: { keepUpdated?: boolean } = {}): Promise<Item> {
    if (!this.key) throw new Error("Locked")
    const now = Date.now()
    const old = this.items.get(item.id)
    const next: Item = { ...item, updated: opts.keepUpdated ? (item.updated ?? now) : now, created: item.created ?? old?.created ?? now }
    if (old && old.password && old.password !== next.password) {
      next.history = [{ password: old.password, changed: now }, ...(old.history ?? [])].slice(0, 20)
      next.passwordChanged = now
    }
    const blob = await seal(this.key, await packJson(next), itemAad(next.id))
    this.pending[next.id] = { base: this.baseOf(next.id), updated: next.updated!, deleted: false, blob: b64(blob) }
    this.items.set(next.id, next)
    await local.set({ pending: this.pending })
    this.schedulePush()
    this.changed()
    return next
  }

  private baseOf(id: string) {
    return this.pending[id]?.base ?? this.vault.recs[id]?.rev ?? 0
  }

  async trash(id: string) {
    const i = this.items.get(id)
    if (i) await this.save({ ...i, deletedAt: Date.now() })
  }
  async restore(id: string) {
    const i = this.items.get(id)
    if (i) await this.save({ ...i, deletedAt: 0 })
  }
  async purge(id: string) {
    this.pending[id] = { base: this.baseOf(id), updated: Date.now(), deleted: true, blob: "" }
    this.items.delete(id)
    await local.set({ pending: this.pending })
    this.schedulePush()
    this.changed()
  }

  /** A new vault, when the account has none yet: the same scheme the app uses. */
  async create(password: string) {
    if (!this.auth) throw new Error("Sign in first")
    await this.sync()
    if (this.vault.keys) throw new Error("This account already has a vault. Unlock it with its master password.")
    const kdf: Kdf = { alg: "argon2id", m: 49152, t: 3, p: 2, salt: b64(crypto.getRandomValues(new Uint8Array(16))) }
    const mk = await deriveMasterKey(password, kdf)
    const raw = crypto.getRandomValues(new Uint8Array(32))
    const wrappedKey = b64(await seal(await aesKey(mk), raw, WRAP_AAD))
    mk.fill(0)
    this.vault = { keys: { vaultId: randomId(16), kdf, wrappedKey }, rev: 0, recs: {}, created: true }
    await local.set({ vault: this.vault })
    await this.useKey(raw, true)
    raw.fill(0)
    this.pending[META_ID] = { base: 0, updated: Date.now(), deleted: false, blob: b64(await seal(this.key!, await packJson({}), META_AAD)) }
    await local.set({ pending: this.pending })
    await this.push()
  }

  // ---------- sync ----------

  private schedulePush() {
    if (this.pushTimer) clearTimeout(this.pushTimer)
    this.pushTimer = setTimeout(() => void this.sync().catch(() => {}), 800)
  }

  sync(): Promise<void> {
    if (!this.syncP)
      this.syncP = this.doSync().finally(() => {
        this.syncP = null
      })
    return this.syncP
  }

  private async doSync() {
    await this.load()
    if (!this.auth) return
    this.syncing = true
    this.changed()
    try {
      for (let round = 0; round < 4; round++) {
        await this.pull()
        if (!Object.keys(this.pending).length) break
        if (!(await this.push())) break
      }
      this.error = null
      this.lastSync = Date.now()
      await local.set({ lastSync: this.lastSync })
    } catch (e) {
      this.error = e instanceof ApiErr ? explain(e.code) : e instanceof Error ? e.message : String(e)
      if (e instanceof ApiErr && e.status === 401) this.error = null
    } finally {
      this.syncing = false
      this.changed()
    }
  }

  private async pull() {
    const r = await this.api(`/api/vault?since=${this.vault.keys ? this.vault.rev : 0}`)
    if (r.status === 204) return
    const { header, records } = decodeVault(await r.arrayBuffer())
    if (!header.keys) {
      // the account has no vault on the server
      if (!this.vault.created) this.vault = { keys: null, rev: 0, recs: {} }
      await local.set({ vault: this.vault })
      return
    }
    const old = this.vault.keys
    if (!old || old.vaultId !== header.keys.vaultId) {
      // a different vault than the one held here: start over from the server's
      if (old) {
        this.pending = {}
        await local.set({ pending: {} })
        await this.lock()
      }
      this.vault = { keys: header.keys, rev: 0, recs: {} }
    } else if (old.wrappedKey !== header.keys.wrappedKey) {
      this.vault.keys = header.keys
      this.rekeyed = true
      await local.set({ rekeyed: true })
    }
    if (header.full) this.vault.recs = {}
    const touched: string[] = []
    for (const x of records) this.take(x, touched)
    this.vault.rev = header.rev
    this.vault.created = false
    await local.set({ vault: this.vault, pending: this.pending })
    if (this.key) {
      const before = this.failed
      await Promise.all(touched.map((id) => this.decryptOne(id)))
      if (this.failed > before && this.failed >= touched.length && touched.length > 0) {
        // the vault key itself changed elsewhere: ask for the password again
        await this.lock()
        this.rekeyed = true
        await local.set({ rekeyed: true })
      }
    }
    this.changed()
  }

  private take(x: WireRecord, touched: string[]) {
    this.vault.recs[x.id] = { rev: x.rev, updated: x.updated, deleted: x.deleted, blob: x.deleted ? "" : b64(x.blob) }
    const p = this.pending[x.id]
    if (p && x.rev > p.base) {
      // changed on another device too: the later edit wins
      if (x.updated >= p.updated) delete this.pending[x.id]
      else p.base = x.rev
    }
    touched.push(x.id)
  }

  /** Sends what changed here. False when nothing more can be done this round. */
  private async push(): Promise<boolean> {
    const keys = this.vault.keys
    if (!keys) return false
    const ids = Object.keys(this.pending)
    if (!ids.length) return false
    const sent = ids.map((id) => ({ id, p: this.pending[id] }))
    const records: WireRecord[] = sent.map(({ id, p }) => ({ id, rev: p.base, updated: p.updated, deleted: p.deleted, blob: b64d(p.blob) }))
    const body = encodePush({ vaultId: keys.vaultId, ...(this.vault.created ? { keys } : {}) }, records)
    let res: { rev: number; accepted: { id: string; rev: number }[]; conflicts: { id: string; rev: number }[] }
    try {
      res = await (await this.api("/api/vault", { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: body as BodyInit })).json()
    } catch (e) {
      if (e instanceof ApiErr && e.code === "other_vault") {
        // replaced elsewhere: what's here can't go there
        this.vault = { keys: null, rev: 0, recs: {} }
        this.pending = {}
        await local.set({ vault: this.vault, pending: {} })
        await this.lock()
        return true
      }
      if (e instanceof ApiErr && e.code === "keys_changed") return true
      throw e
    }
    const byId = new Map(sent.map((s) => [s.id, s.p]))
    for (const a of res.accepted) {
      const p = byId.get(a.id)!
      this.vault.recs[a.id] = { rev: a.rev, updated: p.updated, deleted: p.deleted, blob: p.deleted ? "" : p.blob }
      if (this.pending[a.id] === p) delete this.pending[a.id]
      else if (this.pending[a.id]) this.pending[a.id].base = a.rev
    }
    this.vault.rev = Math.max(this.vault.rev, res.rev)
    this.vault.created = false
    await local.set({ vault: this.vault, pending: this.pending })
    return res.conflicts.length > 0
  }
}

type PinRec = { salt: string; wrapped: string; tries: number }

async function pinKey(pin: string, salt: Uint8Array): Promise<Uint8Array> {
  return argon2id({ password: pin, salt, memorySize: 19456, iterations: 2, parallelism: 1, hashLength: 32, outputType: "binary" })
}

function explain(code: string): string {
  switch (code) {
    case "quota":
      return "Your 1 MB of pass.devh.in storage is full. Add a devh.in address for unlimited storage."
    case "item_too_large":
      return "An item is too large to sync."
    case "try_again":
      return "pass.devh.in is busy. Trying again soon."
    case "no_vault":
      return "There's no vault on pass.devh.in yet."
    default:
      return code.startsWith("http_") ? "Can't reach pass.devh.in" : code
  }
}

export const engine = new Engine()
