import { browser, type Browser } from "wxt/browser"
import { engine } from "@/lib/engine"
import { PUBLIC, type Brief, type FillData, type MenuKind, type PageInfo } from "@/lib/msg"
import { hostOf, kindOf, subtitle, type Item, type Passkey } from "@/lib/model"
import { baseDomain, itemMatches, loginsFor, rpIdAllowed } from "@/lib/match"
import { parseTotp, totpCode } from "@/lib/totp"
import { generate } from "@/lib/gen"
import { cardOf, identityOf } from "@/lib/filldata"
import { randomId, uuid } from "@/lib/b64u"
import { assert, create, nextCounter, sameId, supportsEs256, type CreateOptions, type GetOptions } from "@/lib/webauthn"
import type { Settings } from "@/lib/settings"
import { checkUpdate } from "@/lib/update"

type Sender = Browser.runtime.MessageSender
type Msg = { t: string; [k: string]: unknown }

/** A frame we show something in (inline menu, save bar, passkey prompt), keyed by a random token. */
type Slot = { tabId: number; frameId: number; url: string; created: number }
type MenuSlot = Slot & { kind: MenuKind }
type BarSlot = Slot & { type: "add" | "update"; id?: string; username: string; password: string; host: string }
type PkSlot = Slot & {
  type: "create" | "get"
  rpId: string
  origin: string
  crossOrigin: boolean
  create?: CreateOptions
  get?: GetOptions
  conditional?: boolean
}

const session = browser.storage.session
const slotGet = async <T>(token: string) => (await session.get(`slot:${token}`))[`slot:${token}`] as T | undefined
const slotSet = (token: string, v: unknown) => session.set({ [`slot:${token}`]: v })
const slotDel = (token: string) => session.remove(`slot:${token}`)

export default defineBackground(() => {
  // session storage readable by content scripts would leak the key: keep it to extension pages
  void browser.storage.session.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" })

  browser.runtime.onMessage.addListener((m: Msg, sender, reply) => {
    if (!m || typeof m.t !== "string" || m.t.startsWith("offscreen")) return
    handle(m, sender).then(
      (v) => reply({ ok: true, v }),
      (e: unknown) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) })
    )
    return true
  })

  browser.alarms.create("tick", { periodInMinutes: 1 })
  void checkUpdate()
  browser.alarms.onAlarm.addListener(async (a) => {
    await engine.load()
    if (a.name === "tick") {
      if (await engine.idleLockDue()) await engine.lock()
      const n = ((await session.get("ticks")).ticks as number | undefined) ?? 0
      await session.set({ ticks: n + 1 })
      if (engine.signedIn && n % 5 === 0) void engine.sync().catch(() => {})
      void checkUpdate()
    } else if (a.name === "clip") {
      await clip("")
    }
  })

  browser.idle.onStateChanged.addListener(async (s) => {
    await engine.load()
    if (s === "locked" && engine.settings.lockOnSleep) await engine.lock()
  })

  browser.tabs.onUpdated.addListener(async (tabId, info, tab) => {
    if (info.url?.startsWith(`${PUBLIC}/auth/ext-done`)) await signInLanded(tabId, info.url)
    if (info.status === "complete" && tab.active) void refreshTab(tab)
  })
  browser.tabs.onActivated.addListener(async ({ tabId }) => void refreshTab(await browser.tabs.get(tabId)))
  browser.tabs.onRemoved.addListener((tabId) => void session.remove(`bar:${tabId}`))

  browser.commands.onCommand.addListener(async (c) => {
    await engine.load()
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
    if (c === "lock") return engine.lock()
    if (!tab?.id) return
    if (c === "autofill") {
      if (!engine.key) return openPopup()
      const best = loginsFor(engine.items.values(), tab.url ?? "", engine.settings.defaultMatch)
        .filter((i) => !i.reprompt)
        .sort((a, b) => (engine.used[b.id] ?? 0) - (engine.used[a.id] ?? 0))[0]
      if (best) await fillTab(tab.id, undefined, best)
    } else if (c === "generate") {
      const pw = await newPassword()
      await clip(pw)
      await sendTab(tab.id, undefined, { t: "fillFocused", data: { kind: "text", value: pw } satisfies FillData, password: true })
    }
  })

  browser.contextMenus.onClicked.addListener(async (info, tab) => {
    await engine.load()
    const id = String(info.menuItemId)
    if (!tab?.id) return
    if (id === "unlock") return openPopup()
    if (id === "gen") {
      const pw = await newPassword()
      await clip(pw)
      return sendTab(tab.id, info.frameId, { t: "fillFocused", data: { kind: "text", value: pw } satisfies FillData, password: true })
    }
    const [what, itemId] = id.split(":")
    const item = engine.items.get(itemId)
    if (!item) return
    if (item.reprompt && !(await engine.recentlyVerified())) return openPopup()
    if (what === "fill") await fillTab(tab.id, info.frameId, item)
    else if (what === "cu") await clip(item.username ?? "")
    else if (what === "cp") await clipSecret(item.password ?? "")
    else if (what === "ct") await clipSecret(await codeOf(item))
  })

  engine.onChange(() => void refreshActive())
  void engine.load().then(refreshActive)
})

// ---------- the message API ----------

async function handle(m: Msg, s: Sender): Promise<unknown> {
  await engine.load()
  const fromPage = !!s.tab && !s.url?.startsWith(browser.runtime.getURL("/"))
  if (fromPage) return pageMessage(m, s)
  switch (m.t) {
    case "status":
      return { ...engine.status(), hasPin: await engine.hasPin(), pinKept: await engine.pinKept() }
    case "signIn":
      return signIn()
    case "signOut":
      return engine.signOut()
    case "refreshMe":
      return engine.refreshMe()
    case "unlock":
      return engine.unlock(String(m.pw))
    case "unlockPin":
      return engine.unlockPin(String(m.pin))
    case "setPin":
      return engine.setPin(m.pin ? String(m.pin) : null, !!m.keep)
    case "keepPin":
      return engine.keepPin(!!m.keep)
    case "verify":
      return engine.verify(String(m.pw))
    case "lock":
      return engine.lock()
    case "create":
      return engine.create(String(m.pw))
    case "settle":
      return engine.settle(m.mode as "merge" | "server" | "browser", m.pw ? String(m.pw) : undefined)
    case "wipe":
      return engine.wipe()
    case "sync":
      return engine.sync()
    case "touch":
      return engine.touch()
    case "items":
      await engine.touch()
      return { items: [...engine.items.values()], meta: engine.meta, used: engine.used, failed: engine.failed }
    case "save":
      return engine.save(m.item as Item)
    case "trash":
      return engine.trash(String(m.id))
    case "restore":
      return engine.restore(String(m.id))
    case "purge":
      return engine.purge(String(m.id))
    case "settings":
      return engine.settings
    case "setSettings":
      return engine.saveSettings(m.settings as Partial<Settings>)
    case "generate":
      return newPassword()
    case "history":
      return ((await browser.storage.local.get("genHistory")).genHistory as unknown[]) ?? []
    case "clearHistory":
      return browser.storage.local.remove("genHistory")
    case "copied":
      return scheduleClear(!!m.secret)
    case "code":
      return codeOf(engine.items.get(String(m.id)))
    case "fill": {
      const tab = (await browser.tabs.query({ active: true, currentWindow: true }))[0]
      const item = engine.items.get(String(m.id))
      if (!tab?.id || !item) throw new Error("Nothing to fill")
      if (kindOf(item) === "LOGIN" && !itemMatches(item, tab.url ?? "", engine.settings.defaultMatch)) throw new Error("This login isn't saved for this site")
      await fillTab(tab.id, undefined, item)
      return
    }
    // frames of ours inside pages (menu.html, bar.html, passkey.html)
    case "menuData":
      return menuData(String(m.token))
    case "menuFill":
      return menuFill(String(m.token), String(m.id))
    case "menuGen":
      return menuGen(String(m.token), String(m.value ?? ""))
    case "menuPasskey":
      return menuPasskey(String(m.token), String(m.credentialId))
    case "barInfo":
      return slotGet<BarSlot>(String(m.token)).then((b) => (b ? { type: b.type, host: b.host, username: b.username, locked: !engine.key, title: b.id ? engine.items.get(b.id)?.title : "" } : null))
    case "barAct":
      return barAct(String(m.token), String(m.act))
    case "pkInfo":
      return pkInfo(String(m.token))
    case "pkCreateDo":
      return pkCreateDo(String(m.token), (m.itemId as string | null) ?? null)
    case "pkGetDo":
      return pkGetDo(String(m.token), String(m.credentialId))
    case "pkCancel":
      return pkCancel(String(m.token), !!m.fallback, m.error ? String(m.error) : undefined)
  }
  throw new Error(`unknown ${m.t}`)
}

/** Content scripts: they learn titles of what fits their own page, never secrets. */
async function pageMessage(m: Msg, s: Sender): Promise<unknown> {
  const tabId = s.tab!.id!
  const frameId = s.frameId ?? 0
  const url = s.url ?? s.tab?.url ?? ""
  switch (m.t) {
    case "page": {
      const st = engine.settings
      const barTok = frameId === 0 ? (((await session.get(`bar:${tabId}`))[`bar:${tabId}`] as string | undefined) ?? null) : null
      const bar = barTok && (await slotGet<BarSlot>(barTok)) && Date.now() - (await slotGet<BarSlot>(barTok))!.created < 120_000 ? barTok : null
      return {
        locked: !engine.key,
        signedIn: engine.hasVault,
        inlineMenu: st.inlineMenu && !neverHere(url),
        menuOnFocus: st.menuOnFocus,
        savePrompts: st.savePrompts && !neverHere(url),
        autofillOnLoad: st.autofillOnLoad,
        passkeys: st.passkeys,
        logins: engine.key ? loginsFor(engine.items.values(), url, st.defaultMatch).length : 0,
        bar,
      } satisfies PageInfo
    }
    case "menuOpen": {
      const token = randomId(18)
      await slotSet(token, { tabId, frameId, url, kind: m.kind as MenuKind, created: Date.now() } satisfies MenuSlot)
      return token
    }
    case "autoFill": {
      if (!engine.key || !engine.settings.autofillOnLoad) return
      const best = loginsFor(engine.items.values(), url, engine.settings.defaultMatch)
        .filter((i) => !i.reprompt)
        .sort((a, b) => (engine.used[b.id] ?? 0) - (engine.used[a.id] ?? 0))[0]
      if (best) await sendTab(tabId, frameId, { t: "fill", data: await fillOf(best, "login") })
      return
    }
    case "capture":
      return capture(tabId, frameId, url, String(m.username ?? ""), String(m.password ?? ""))
    case "pkCreate":
      return pkRequest(tabId, frameId, url, s, "create", m.options as CreateOptions, false)
    case "pkGet":
      return pkRequest(tabId, frameId, url, s, "get", m.options as GetOptions, !!m.conditional)
    case "pkAbort":
      return slotDel(String(m.token))
  }
  throw new Error("not allowed")
}

// ---------- sign-in: a tab in this window, never a new window ----------

async function signIn() {
  const nonce = randomId(24)
  const device = deviceName()
  const tab = await browser.tabs.create({ url: `${PUBLIC}/auth/app?nonce=${nonce}&device=${encodeURIComponent(device)}&to=ext` })
  await session.set({ signin: { nonce, tabId: tab.id } })
}

async function signInLanded(tabId: number, url: string) {
  const si = (await session.get("signin")).signin as { nonce: string; tabId: number } | undefined
  if (!si) return
  const u = new URL(url)
  const code = u.searchParams.get("code")
  await session.remove("signin")
  if (code) {
    try {
      await engine.finishSignIn(code, si.nonce)
      await browser.tabs.remove(tabId).catch(() => {})
    } catch (e) {
      engine.error = e instanceof Error ? e.message : String(e)
    }
  }
}

function deviceName() {
  const ua = navigator.userAgent
  const b = /Firefox\//.test(ua) ? "Firefox" : /Edg\//.test(ua) ? "Edge" : /Brave/.test(ua) ? "Brave" : "Chrome"
  const os = /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "macOS" : /Android/.test(ua) ? "Android" : /CrOS/.test(ua) ? "ChromeOS" : "Linux"
  return `${b} on ${os}`
}

async function openPopup() {
  try {
    await browser.action.openPopup()
  } catch {
    /* needs a user gesture on some browsers */
  }
}

// ---------- filling ----------

async function codeOf(i?: Item): Promise<string> {
  const t = i?.totp ? parseTotp(i.totp) : null
  return t ? totpCode(t) : ""
}

async function fillOf(i: Item, as: "login" | "totp" | "card" | "identity"): Promise<FillData> {
  if (as === "card") return { kind: "card", card: cardOf(i) }
  if (as === "identity") return { kind: "identity", fields: identityOf(i) }
  const totp = await codeOf(i)
  // Every frame that gets this checks its own address against the login (content script), so a login
  // matched for the page never lands in another site's iframe inside it.
  const match = { uris: i.uris ?? [], uriMatch: i.uriMatch ?? {}, def: engine.settings.defaultMatch }
  if (as === "totp") return { kind: "totp", totp, match }
  return { kind: "login", username: i.username ?? "", password: i.password ?? "", totp, match }
}

async function sendTab(tabId: number, frameId: number | undefined, msg: unknown) {
  try {
    await browser.tabs.sendMessage(tabId, msg, frameId === undefined ? undefined : { frameId })
  } catch {
    /* no content script there (a browser page) */
  }
}

async function fillTab(tabId: number, frameId: number | undefined, i: Item) {
  const k = kindOf(i)
  const as = k === "LOGIN" ? "login" : k === "CARD" ? "card" : "identity"
  const data = await fillOf(i, as)
  await sendTab(tabId, frameId, { t: "fill", data })
  await engine.markUsed(i.id)
  if (data.kind === "login" && data.totp && engine.settings.copyTotp) await clipSecret(data.totp)
}

// ---------- clipboard ----------

async function clip(text: string) {
  if (import.meta.env.FIREFOX) {
    await navigator.clipboard.writeText(text || " ").catch(() => {})
    return
  }
  const chromeApi = (globalThis as unknown as { chrome: { offscreen: { hasDocument?: () => Promise<boolean>; createDocument: (o: unknown) => Promise<void> } } }).chrome
  try {
    if (!(await chromeApi.offscreen.hasDocument?.()))
      await chromeApi.offscreen.createDocument({ url: "offscreen.html", reasons: ["CLIPBOARD"], justification: "Copy and clear passwords" })
  } catch {
    /* already there */
  }
  await browser.runtime.sendMessage({ t: "offscreen-copy", text }).catch(() => {})
}

async function clipSecret(text: string) {
  if (!text) return
  await clip(text)
  await scheduleClear(true)
}

async function scheduleClear(secret: boolean) {
  const s = engine.settings.clearClipboard
  if (secret && s > 0) await browser.alarms.create("clip", { when: Date.now() + s * 1000 })
}

async function newPassword() {
  const pw = generate(engine.settings.gen)
  const h = (((await browser.storage.local.get("genHistory")).genHistory as { password: string; changed: number }[]) ?? []).slice(0, 49)
  await browser.storage.local.set({ genHistory: [{ password: pw, changed: Date.now() }, ...h] })
  return pw
}

// ---------- badge and context menu ----------

async function refreshActive() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true }).catch(() => [])
  if (tab) await refreshTab(tab)
}

let menuBusy = Promise.resolve()

async function refreshTab(tab: Browser.tabs.Tab) {
  await engine.load()
  const url = tab.url ?? ""
  const logins = engine.key ? loginsFor(engine.items.values(), url, engine.settings.defaultMatch) : []
  if (tab.id !== undefined) {
    await browser.action.setBadgeBackgroundColor({ color: "#0e7490" }).catch(() => {})
    await browser.action.setBadgeText({ tabId: tab.id, text: logins.length ? String(Math.min(logins.length, 99)) : "" }).catch(() => {})
  }
  menuBusy = menuBusy.then(() => buildMenus(logins)).catch(() => {})
}

async function buildMenus(logins: Item[]) {
  await browser.contextMenus.removeAll()
  const ctx = ["page", "editable", "frame", "selection"] as ["page", "editable", "frame", "selection"]
  browser.contextMenus.create({ id: "root", title: "devh Pass", contexts: ctx })
  if (!engine.key) {
    browser.contextMenus.create({ id: "unlock", parentId: "root", title: engine.hasVault ? "Unlock…" : "Set up devh Pass…", contexts: ctx })
    return
  }
  const sub = (id: string, title: string, list: Item[]) => {
    browser.contextMenus.create({ id, parentId: "root", title, contexts: ctx, enabled: list.length > 0 })
    for (const i of list.slice(0, 12))
      browser.contextMenus.create({ id: `${id}:${i.id}`, parentId: id, title: `${i.title || hostOf(i.uris?.[0] ?? "")}${i.username ? ` (${i.username})` : ""}`, contexts: ctx })
  }
  sub("fill", "Fill login", logins)
  sub("cu", "Copy username", logins.filter((i) => i.username))
  sub("cp", "Copy password", logins.filter((i) => i.password))
  sub("ct", "Copy 2FA code", logins.filter((i) => i.totp))
  browser.contextMenus.create({ id: "sep", parentId: "root", type: "separator", contexts: ctx })
  browser.contextMenus.create({ id: "gen", parentId: "root", title: "Generate password (copied)", contexts: ctx })
}

// ---------- the in-field menu ----------

const brief = (i: Item): Brief => ({
  id: i.id,
  title: i.title || hostOf(i.uris?.[0] ?? "") || "Untitled",
  sub: subtitle(i),
  host: hostOf(i.uris?.[0] ?? ""),
  totp: !!i.totp,
  reprompt: !!i.reprompt,
  passkeys: i.passkeys?.length ?? 0,
})

async function menuData(token: string) {
  const s = await slotGet<MenuSlot>(token)
  if (!s) throw new Error("expired")
  await engine.touch()
  const base = { kind: s.kind, host: hostOf(s.url), locked: !engine.key, signedIn: engine.hasVault, hasPin: await engine.hasPin(), favicons: engine.settings.favicons }
  if (!engine.key) return { ...base, items: [], passkeys: [] }
  const all = [...engine.items.values()].filter((i) => !i.deletedAt)
  const logins = loginsFor(all, s.url, engine.settings.defaultMatch)
  let items: Item[] = logins
  if (s.kind === "totp") items = logins.filter((i) => i.totp)
  if (s.kind === "card") items = all.filter((i) => kindOf(i) === "CARD")
  if (s.kind === "identity") items = all.filter((i) => kindOf(i) === "IDENTITY" || kindOf(i) === "ID")
  // a conditional passkey request waiting in this frame
  const pk = await conditionalFor(s.tabId, s.frameId)
  const passkeys = pk ? candidates(pk.slot).map(({ item, pk: p }) => ({ id: p.credentialId, title: p.userName || p.userDisplayName || item.username || "Passkey", sub: item.title ?? p.rpId, token: pk.token })) : []
  return { ...base, items: items.slice(0, 50).map(brief), passkeys, suggestion: s.kind === "newpw" ? generate(engine.settings.gen) : "" }
}

async function menuFill(token: string, id: string) {
  const s = await slotGet<MenuSlot>(token)
  const i = engine.items.get(id)
  if (!s || !i) throw new Error("expired")
  if (i.reprompt && !(await engine.recentlyVerified())) throw new Error("reprompt")
  const k = kindOf(i)
  if (k === "LOGIN" && !itemMatches(i, s.url, engine.settings.defaultMatch)) throw new Error("This login isn't saved for this site")
  const as = s.kind === "card" ? "card" : s.kind === "identity" ? "identity" : s.kind === "totp" ? "totp" : "login"
  const data = await fillOf(i, as)
  await sendTab(s.tabId, s.frameId, { t: "fill", data })
  await engine.markUsed(i.id)
  if (data.kind === "login" && data.totp && engine.settings.copyTotp) await clipSecret(data.totp)
}

async function menuGen(token: string, value: string) {
  const s = await slotGet<MenuSlot>(token)
  if (!s) throw new Error("expired")
  const h = (((await browser.storage.local.get("genHistory")).genHistory as { password: string; changed: number }[]) ?? []).slice(0, 49)
  await browser.storage.local.set({ genHistory: [{ password: value, changed: Date.now() }, ...h] })
  await sendTab(s.tabId, s.frameId, { t: "fillFocused", data: { kind: "text", value } satisfies FillData, password: true })
}

async function menuPasskey(token: string, credentialId: string) {
  const s = await slotGet<MenuSlot>(token)
  if (!s) throw new Error("expired")
  const pk = await conditionalFor(s.tabId, s.frameId)
  if (!pk) throw new Error("The site stopped asking")
  await pkGetDo(pk.token, credentialId)
}

// ---------- save prompts ----------

function neverHere(url: string) {
  const h = hostOf(url)
  return !!h && engine.settings.neverDomains.some((d) => h === d || h.endsWith("." + d))
}

async function capture(tabId: number, frameId: number, url: string, username: string, password: string) {
  if (!password || !engine.settings.savePrompts || neverHere(url) || !/^https?:/.test(url) || !engine.hasVault) return null
  let type: "add" | "update" = "add"
  let id: string | undefined
  if (engine.key) {
    const logins = loginsFor(engine.items.values(), url, engine.settings.defaultMatch)
    const same = logins.find((i) => (i.username ?? "").toLowerCase() === username.toLowerCase())
    if (same) {
      if (same.password === password) return null
      type = "update"
      id = same.id
    } else if (!username && logins.some((i) => i.password === password)) return null
    else if (logins.some((i) => i.password === password && !i.username)) return null
  }
  const token = randomId(18)
  await slotSet(token, { tabId, frameId, url, created: Date.now(), type, id, username, password, host: hostOf(url) } satisfies BarSlot)
  await session.set({ [`bar:${tabId}`]: token })
  // the bar shows in the top frame, now and again after the page moves on
  await sendTab(tabId, 0, { t: "showBar", token })
  return null
}

async function barAct(token: string, act: string) {
  const b = await slotGet<BarSlot>(token)
  if (!b) return
  await slotDel(token)
  await session.remove(`bar:${b.tabId}`)
  if (act === "never") {
    await engine.saveSettings({ neverDomains: [...new Set([...engine.settings.neverDomains, baseDomain(b.host)])] })
    return
  }
  if (act !== "save") return
  if (!engine.key) throw new Error("Locked")
  if (b.type === "update" && b.id) {
    const i = engine.items.get(b.id)
    if (i) await engine.save({ ...i, password: b.password })
    return
  }
  const origin = (() => {
    try {
      return new URL(b.url).origin
    } catch {
      return b.url
    }
  })()
  await engine.save({ id: uuid(), kind: "LOGIN", title: b.host, username: b.username, password: b.password, uris: [origin], created: Date.now() })
}

// ---------- passkeys ----------

function candidates(p: PkSlot): { item: Item; pk: Passkey }[] {
  const allow = p.get?.allowCredentials ?? []
  const out: { item: Item; pk: Passkey }[] = []
  for (const item of engine.items.values()) {
    if (item.deletedAt) continue
    for (const pk of item.passkeys ?? [])
      if (pk.rpId === p.rpId && (!allow.length || allow.some((a) => sameId(a.id, pk.credentialId)))) out.push({ item, pk })
  }
  return out
}

async function conditionalFor(tabId: number, frameId: number): Promise<{ token: string; slot: PkSlot } | null> {
  const token = ((await session.get(`cond:${tabId}:${frameId}`))[`cond:${tabId}:${frameId}`] as string | undefined) ?? ""
  const slot = token ? await slotGet<PkSlot>(token) : undefined
  return slot ? { token, slot } : null
}

async function pkRequest(tabId: number, frameId: number, url: string, s: Sender, type: "create" | "get", options: CreateOptions | GetOptions, conditional: boolean) {
  if (!engine.settings.passkeys || !engine.hasVault) return { fallback: true }
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return { fallback: true }
  }
  if (u.protocol !== "https:" && u.hostname !== "localhost") return { fallback: true }
  const rpId = (type === "create" ? (options as CreateOptions).rp?.id : (options as GetOptions).rpId) || u.hostname
  if (!rpIdAllowed(rpId, u.hostname)) return { error: "SecurityError" }
  if (type === "create" && !supportsEs256(options as CreateOptions)) return { fallback: true }
  const token = randomId(18)
  const slot: PkSlot = {
    tabId, frameId, url, created: Date.now(), type, rpId, origin: u.origin, crossOrigin: frameId !== 0 && !!s.tab?.url && new URL(s.tab.url).origin !== u.origin,
    create: type === "create" ? (options as CreateOptions) : undefined,
    get: type === "get" ? (options as GetOptions) : undefined,
    conditional,
  }
  if (type === "get" && engine.key && !candidates(slot).length) return { fallback: true }
  if (conditional && !engine.key) return { fallback: true }
  await slotSet(token, slot)
  if (conditional) {
    await session.set({ [`cond:${tabId}:${frameId}`]: token })
    return { conditional: token }
  }
  return { ui: token }
}

async function pkInfo(token: string) {
  const p = await slotGet<PkSlot>(token)
  if (!p) return null
  await engine.touch()
  const base = { type: p.type, rpId: p.rpId, locked: !engine.key, hasPin: await engine.hasPin() }
  if (!engine.key) return base
  if (p.type === "create") {
    const o = p.create!
    const excluded = (o.excludeCredentials ?? []).some((x) => candidates({ ...p, get: { challenge: "", allowCredentials: [x] } }).length > 0)
    const logins = loginsFor(engine.items.values(), p.url, engine.settings.defaultMatch).map(brief)
    return { ...base, rpName: o.rp?.name || p.rpId, userName: o.user?.name ?? "", displayName: o.user?.displayName ?? "", excluded, logins }
  }
  return {
    ...base,
    passkeys: candidates(p).map(({ item, pk }) => ({ id: pk.credentialId, title: pk.userName || pk.userDisplayName || item.username || "Passkey", sub: item.title ?? p.rpId })),
  }
}

async function pkFinish(p: PkSlot, token: string, out: Record<string, unknown>) {
  await slotDel(token)
  await session.remove(`cond:${p.tabId}:${p.frameId}`)
  await sendTab(p.tabId, p.frameId, { t: "pkDone", token, ...out })
}

async function pkCreateDo(token: string, itemId: string | null) {
  const p = await slotGet<PkSlot>(token)
  if (!p || p.type !== "create") throw new Error("expired")
  if (!engine.key) throw new Error("Locked")
  const o = p.create!
  const { passkey, result } = await create(o, p.rpId, p.origin, p.crossOrigin)
  const existing = itemId ? engine.items.get(itemId) : undefined
  if (existing) {
    // a site keeps one passkey per account: replace the one for the same user
    const keep = (existing.passkeys ?? []).filter((x) => !(x.rpId === passkey.rpId && x.userHandle === passkey.userHandle))
    await engine.save({ ...existing, passkeys: [...keep, passkey] })
  } else {
    await engine.save({ id: uuid(), kind: "LOGIN", title: o.rp?.name || p.rpId, username: o.user?.name ?? "", uris: [p.origin], passkeys: [passkey], created: Date.now() })
  }
  await pkFinish(p, token, { result })
}

async function pkGetDo(token: string, credentialId: string) {
  const p = await slotGet<PkSlot>(token)
  if (!p || p.type !== "get") throw new Error("expired")
  if (!engine.key) throw new Error("Locked")
  const c = candidates(p).find((x) => x.pk.credentialId === credentialId)
  if (!c) throw new Error("That passkey is gone")
  const counter = nextCounter(c.pk)
  const result = await assert(c.pk, p.get!.challenge, p.origin, p.crossOrigin, counter)
  if (counter > 0) {
    const now = Date.now()
    await engine.save({ ...c.item, passkeys: (c.item.passkeys ?? []).map((x) => (x.credentialId === c.pk.credentialId ? { ...x, counter, lastUsed: now } : x)) }, { keepUpdated: true })
  }
  await engine.markUsed(c.item.id)
  await pkFinish(p, token, { result })
}

async function pkCancel(token: string, fallback: boolean, error?: string) {
  const p = await slotGet<PkSlot>(token)
  if (!p) return
  await pkFinish(p, token, fallback ? { fallback: true } : { error: error === "InvalidStateError" ? error : "NotAllowedError" })
}
