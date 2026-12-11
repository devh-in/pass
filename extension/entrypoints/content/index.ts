// In every page and frame: finds login/2FA/card/identity fields, shows the devh Pass icon and menu in them,
// fills, offers to save what was typed, and carries passkey requests between the page and the background.
// Our UI is extension frames inside a closed shadow root, so the page can't read or restyle it.
import { browser } from "wxt/browser"
import { send, type FillData, type FillMatch, type MenuKind, type PageInfo } from "@/lib/msg"
import { itemMatches } from "@/lib/match"
import type { Item } from "@/lib/model"
import {
  cardTarget, digitBoxes, identityTarget, isPassword, isTextual, isTotp, kindFor, passwordsIn, scopeOf, usernameFor, visible, type Input,
} from "@/lib/fields"

export default defineContentScript({
  matches: ["<all_urls>"],
  allFrames: true,
  matchAboutBlank: true,
  runAt: "document_start",
  main() {
    bridgePasskeys()
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => void start(), { once: true })
    else void start()
  },
})

let info: PageInfo | null = null
const top = window === window.top

async function refreshInfo() {
  try {
    info = await send<PageInfo>({ t: "page" })
  } catch {
    info = null
  }
  return info
}

async function start() {
  if (!/^(https?|file):/.test(location.protocol) && location.href !== "about:blank") return
  await refreshInfo()
  if (!info) return
  document.addEventListener("focusin", onFocus, true)
  document.addEventListener("focusout", onBlur, true)
  document.addEventListener("click", onClick, true)
  document.addEventListener("submit", onSubmit, true)
  document.addEventListener("keydown", onKey, true)
  document.addEventListener("input", onInput, true)
  window.addEventListener("scroll", place, true)
  window.addEventListener("resize", place)
  if (info.bar && top) showBar(info.bar)
  if (info.autofillOnLoad && !info.locked && info.logins && passwordsIn(document).length) void send({ t: "autoFill" }).catch(() => {})
  const a = document.activeElement
  if (a instanceof HTMLInputElement) onFocus({ target: a } as unknown as FocusEvent)
}

browser.runtime.onMessage.addListener((m: { t: string; data?: FillData; token?: string; password?: boolean } & Record<string, unknown>) => {
  if (m.t === "fill" && m.data) fill(m.data)
  else if (m.t === "fillFocused" && m.data?.kind === "text") fillFocused(m.data.value)
  else if (m.t === "showBar" && m.token && top) showBar(m.token)
  else if (m.t === "pkDone" && m.token) pkDone(m.token, m)
})

// ---------- our shadow host ----------

let host: HTMLElement | null = null
let shadow: ShadowRoot | null = null
let layer: HTMLDivElement | null = null

function ensureHost(): HTMLDivElement {
  if (layer && host?.isConnected) return layer
  host = document.createElement("devh-pass")
  host.style.cssText = "all: initial; position: fixed; inset: 0; width: 0; height: 0; z-index: 2147483647; pointer-events: none;"
  shadow = host.attachShadow({ mode: "closed" })
  shadow.innerHTML = `<style>
    :host { all: initial; }
    .layer { position: fixed; inset: 0; pointer-events: none; }
    .icon { position: fixed; width: 22px; height: 22px; border: 0; padding: 0; margin: 0; cursor: pointer; pointer-events: auto;
      border-radius: 6px; background: #0e7490; display: grid; place-items: center; box-shadow: 0 1px 3px rgba(0,0,0,.25); opacity: .92; }
    .icon:hover { opacity: 1; }
    .icon svg { width: 13px; height: 13px; }
    iframe { position: fixed; border: 0; pointer-events: auto; color-scheme: normal; background: transparent; }
    .menu { border-radius: 12px; box-shadow: 0 10px 34px rgba(0,0,0,.22), 0 0 0 1px rgba(0,0,0,.08); }
    .bar { top: 12px; right: 12px; width: 380px; height: 170px; border-radius: 14px; box-shadow: 0 12px 40px rgba(0,0,0,.25), 0 0 0 1px rgba(0,0,0,.08); }
    .pk { top: 12px; right: 12px; width: 380px; height: 260px; border-radius: 14px; box-shadow: 0 12px 40px rgba(0,0,0,.25), 0 0 0 1px rgba(0,0,0,.08); }
  </style><div class="layer"></div>`
  layer = shadow.querySelector(".layer") as HTMLDivElement
  ;(document.documentElement ?? document.body).appendChild(host)
  return layer
}

const LOCK_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10" width="16" height="11" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>'

function frame(src: string, cls: string): HTMLIFrameElement {
  const f = document.createElement("iframe")
  f.className = cls
  f.src = src
  f.setAttribute("allow", "clipboard-write")
  f.setAttribute("tabindex", "-1")
  ensureHost().appendChild(f)
  return f
}

// ---------- the field icon and menu ----------

let field: Input | null = null
let fieldKind: MenuKind | null = null
let icon: HTMLButtonElement | null = null
let menu: HTMLIFrameElement | null = null
let menuToken = ""
let menuHeight = 120
let suppressUntil = 0

function onFocus(e: FocusEvent) {
  const t = e.target
  if (!info?.inlineMenu || !(t instanceof HTMLInputElement)) return
  const k = kindFor(t)
  if (!k || !visible(t)) return
  if (k === "identity" && !info.signedIn) return
  field = t
  fieldKind = k
  showIcon()
  if (info.menuOnFocus && Date.now() > suppressUntil && (k !== "identity" || !t.value)) void openMenu()
}

function onBlur() {
  setTimeout(() => {
    const a = document.activeElement
    if (a === host || a === field) return
    closeMenu()
    hideIcon()
  }, 160)
}

function onClick(e: MouseEvent) {
  if (e.target === field && !menu && !pendingOpen() && fieldKind) void openMenu()
}

function onKey(e: KeyboardEvent) {
  if (e.key === "Escape" && menu) {
    closeMenu()
    suppressUntil = Date.now() + 1500
  }
  if (e.key === "ArrowDown" && menu && e.target === field) {
    e.preventDefault()
    menu.focus()
    menu.contentWindow?.postMessage({ devhPass: "focus" }, "*")
  }
  if (e.key === "Enter" && e.target instanceof HTMLInputElement && isPassword(e.target)) void captureFrom(e.target)
}

function showIcon() {
  if (!field) return
  if (!icon) {
    icon = document.createElement("button")
    icon.className = "icon"
    icon.innerHTML = LOCK_SVG
    icon.title = "devh Pass"
    icon.addEventListener("mousedown", (e) => e.preventDefault())
    icon.addEventListener("click", () => (menu ? closeMenu() : void openMenu()))
    ensureHost().appendChild(icon)
  }
  icon.style.display = "grid"
  place()
}

function hideIcon() {
  if (icon) icon.style.display = "none"
}

let opening = 0
let openedAt = 0
const pendingOpen = () => Date.now() - openedAt < 400

async function openMenu() {
  if (!field || !fieldKind) return
  closeMenu()
  const mine = ++opening
  openedAt = Date.now()
  let token: string
  try {
    token = await send<string>({ t: "menuOpen", kind: fieldKind })
  } catch {
    return
  }
  // a later open (or a close) won
  if (mine !== opening) return
  menuToken = token
  menu = frame(browser.runtime.getURL(`/menu.html#${menuToken}`), "menu")
  place()
}

function closeMenu() {
  opening++
  menu?.remove()
  menu = null
  menuToken = ""
}

function place() {
  if (!field || !field.isConnected) {
    hideIcon()
    closeMenu()
    return
  }
  const r = field.getBoundingClientRect()
  if (icon) {
    icon.style.left = `${r.right - 28}px`
    icon.style.top = `${r.top + (r.height - 22) / 2}px`
  }
  if (menu) {
    const w = Math.min(380, Math.max(r.width, 300))
    const left = Math.max(6, Math.min(r.left, innerWidth - w - 6))
    const below = innerHeight - r.bottom - 8
    const h = Math.min(menuHeight, 380)
    menu.style.width = `${w}px`
    menu.style.height = `${h}px`
    menu.style.left = `${left}px`
    menu.style.top = below >= h || below > r.top ? `${r.bottom + 4}px` : `${Math.max(4, r.top - h - 4)}px`
  }
}

window.addEventListener("message", (e) => {
  const d = e.data as { devhPass?: string; h?: number } | null
  if (!d?.devhPass) return
  if (menu && e.source === menu.contentWindow) {
    if (d.devhPass === "size" && d.h) {
      menuHeight = d.h
      place()
    } else if (d.devhPass === "close") {
      closeMenu()
      suppressUntil = Date.now() + 1500
      field?.focus()
    }
  } else if (bar && e.source === bar.contentWindow) {
    if (d.devhPass === "size" && d.h) bar.style.height = `${Math.min(d.h, 420)}px`
    if (d.devhPass === "close") {
      bar.remove()
      bar = null
    }
  } else if (pkFrame && e.source === pkFrame.contentWindow) {
    if (d.devhPass === "size" && d.h) pkFrame.style.height = `${Math.min(d.h, 520)}px`
    if (d.devhPass === "close") {
      pkFrame.remove()
      pkFrame = null
    }
  }
})

// ---------- filling ----------

function setValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, v: string) {
  if (el instanceof HTMLSelectElement) {
    const want = v.toLowerCase()
    const o = [...el.options].find((o) => o.value.toLowerCase() === want || o.text.trim().toLowerCase() === want || Number(o.value) === Number(v) && v !== "")
    if (o) el.value = o.value
  } else {
    el.focus({ preventScroll: true })
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, v)
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: v }))
  }
  el.dispatchEvent(new Event("change", { bubbles: true }))
  el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }))
  if (el instanceof HTMLInputElement) el.blur()
}

/** Whether this frame's own page is one the login is saved for (not just the tab's top page). */
function loginBelongsHere(m: FillMatch | undefined): boolean {
  if (!m) return false
  // about:blank / srcdoc frames run as their creator's origin: judge them by it.
  const here = /^https?:/i.test(location.href) ? location.href : self.origin
  if (!/^https?:/i.test(here)) return false
  return itemMatches({ id: "", kind: "LOGIN", uris: m.uris, uriMatch: m.uriMatch } as Item, here, m.def)
}

function fill(d: FillData) {
  if ((d.kind === "login" || d.kind === "totp") && !loginBelongsHere(d.match)) return
  closeMenu()
  suppressUntil = Date.now() + 2000
  const anchor = field ?? document.activeElement ?? document.body
  const root = field ? scopeOf(field) : document
  if (d.kind === "login") {
    const pw = passwordsIn(root)[0] ?? passwordsIn(document)[0] ?? null
    const user = usernameFor(pw, pw ? scopeOf(pw) : root) ?? (field && !isPassword(field) && isTextual(field) ? field : null)
    if (user && d.username) setValue(user, d.username)
    if (pw && d.password) setValue(pw, d.password)
    if (d.totp) fillTotp(d.totp, anchor, false)
  } else if (d.kind === "totp") fillTotp(d.totp, anchor, true)
  else if (d.kind === "card") {
    for (const el of [...scopeOf(anchor).querySelectorAll("input, select")]) {
      if (!visible(el)) continue
      const k = cardTarget(el)
      if (!k) continue
      let v = d.card[k] ?? ""
      if (k === "exp") v = `${d.card.expMonth}/${(d.card.expYear ?? "").slice(-2)}`
      if (k === "expYear" && el instanceof HTMLInputElement && (el.maxLength === 2 || /yy\b/i.test(el.placeholder))) v = (d.card.expYear ?? "").slice(-2)
      if (v) setValue(el as HTMLInputElement, v)
    }
  } else if (d.kind === "identity") {
    for (const el of [...scopeOf(anchor).querySelectorAll("input, select, textarea")]) {
      if (!visible(el) || isPassword(el)) continue
      const k = identityTarget(el)
      const v = k ? d.fields[k] : ""
      if (v) setValue(el as HTMLInputElement, v)
    }
  }
}

function fillTotp(code: string, near: Element, force: boolean) {
  const boxes = digitBoxes(near)
  if (boxes && boxes.length === code.length) {
    boxes.forEach((b, i) => setValue(b, code[i]))
    return
  }
  const t = field && isTotp(field) ? field : ([...document.querySelectorAll("input")].find((i) => visible(i) && isTotp(i)) as Input | undefined)
  if (t) setValue(t, code)
  else if (force && field) setValue(field, code)
}

function fillFocused(v: string) {
  closeMenu()
  const a = (field && field.isConnected ? field : document.activeElement) as Element | null
  if (!(a instanceof HTMLInputElement)) return
  setValue(a, v)
  // a "confirm password" next to it gets the same
  if (isPassword(a)) for (const p of passwordsIn(scopeOf(a))) if (p !== a && !p.value) setValue(p, v)
  lastTyped.set(scopeOf(a), { password: v, username: usernameFor(a, scopeOf(a))?.value ?? "" })
}

// ---------- offering to save ----------

const lastTyped = new Map<ParentNode, { username: string; password: string }>()
let lastCapture = ""

function onInput(e: Event) {
  const t = e.target
  if (!(t instanceof HTMLInputElement)) return
  if (isPassword(t)) {
    t.dataset.devhPassWasPassword = "1"
    const root = scopeOf(t)
    const pws = passwordsIn(root)
    // on a change-password form the new one is the last
    const pw = pws.length >= 2 ? pws[pws.length - 1] : t
    lastTyped.set(root, { password: pw.value, username: usernameFor(pws[0] ?? t, root)?.value ?? lastUser })
  } else if (isTextual(t) && kindFor(t) === "login") lastUser = t.value
}
let lastUser = ""

function onSubmit(e: Event) {
  const f = e.target
  if (f instanceof HTMLFormElement) {
    const pw = passwordsIn(f)[0]
    if (pw) void captureFrom(pw)
  }
}

// a click on a "sign in" button outside any form submit
document.addEventListener(
  "click",
  (e) => {
    const b = (e.target as Element | null)?.closest?.("button, input[type=submit], [role=button], a")
    if (!b) return
    const text = ((b as HTMLElement).innerText || (b as HTMLInputElement).value || b.getAttribute("aria-label") || "").toLowerCase()
    if (!/log ?in|sign ?in|sign ?up|continue|next|submit|register|create|save|update|change|verify/.test(text)) return
    const root = scopeOf(b)
    const pw = passwordsIn(root)[0] ?? passwordsIn(document)[0]
    if (pw) void captureFrom(pw)
  },
  true
)

async function captureFrom(pw: Input) {
  if (!info?.savePrompts) return
  const root = scopeOf(pw)
  const typed = lastTyped.get(root)
  const pws = passwordsIn(root)
  const password = typed?.password || (pws.length >= 2 ? pws[pws.length - 1] : pw).value
  const username = typed?.username || usernameFor(pw, root)?.value || lastUser
  if (!password) return
  const key = `${username}\u0000${password}`
  if (key === lastCapture) return
  lastCapture = key
  await send({ t: "capture", username, password }).catch(() => {})
}

let bar: HTMLIFrameElement | null = null

function showBar(token: string) {
  bar?.remove()
  bar = frame(browser.runtime.getURL(`/bar.html#${token}`), "bar")
}

// ---------- passkeys: page ↔ background ----------

let pkFrame: HTMLIFrameElement | null = null
const pkWaiting = new Map<string, string>() // token → page request id

function bridgePasskeys() {
  window.addEventListener("message", async (e) => {
    if (e.source !== window) return
    const d = e.data as { __devhPass?: string; id?: string; type?: "create" | "get"; options?: unknown; conditional?: boolean } | null
    if (!d?.__devhPass || !d.id) return
    if (d.__devhPass === "abort") {
      for (const [tok, id] of pkWaiting)
        if (id === d.id) {
          pkWaiting.delete(tok)
          void send({ t: "pkAbort", token: tok }).catch(() => {})
          if (pkFrame) {
            pkFrame.remove()
            pkFrame = null
          }
        }
      return
    }
    if (d.__devhPass !== "req") return
    const reply = (r: Record<string, unknown>) => window.postMessage({ __devhPass: "res", id: d.id, ...r }, location.origin === "null" ? "*" : location.origin)
    try {
      const r = await send<{ fallback?: boolean; error?: string; ui?: string; conditional?: string }>({
        t: d.type === "create" ? "pkCreate" : "pkGet",
        options: d.options,
        conditional: !!d.conditional,
      })
      if (r.ui) {
        pkWaiting.set(r.ui, d.id)
        pkFrame?.remove()
        pkFrame = frame(browser.runtime.getURL(`/passkey.html#${r.ui}`), "pk")
      } else if (r.conditional) pkWaiting.set(r.conditional, d.id)
      else reply(r.error ? { error: r.error } : { fallback: true })
    } catch {
      reply({ fallback: true })
    }
  })
}

function pkDone(token: string, m: Record<string, unknown>) {
  const id = pkWaiting.get(token)
  if (!id) return
  pkWaiting.delete(token)
  pkFrame?.remove()
  pkFrame = null
  closeMenu()
  const { t: _t, token: _tok, ...rest } = m
  void _t
  void _tok
  window.postMessage({ __devhPass: "res", id, ...rest }, location.origin === "null" ? "*" : location.origin)
}
