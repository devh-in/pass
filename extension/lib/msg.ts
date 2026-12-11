// Messages between the popup / in-page frames / content scripts and the background.
import { browser } from "wxt/browser"
import type { Item, UriMatch } from "./model"
import type { Settings } from "./settings"

export const PUBLIC: string = import.meta.env.WXT_PASS_URL || "https://pass.devh.in"

export type Status = {
  signedIn: boolean
  emails: string[]
  /** The devh.in address, if any (for the profile's Pass colour). */
  devh: string | null
  /** "none": the account has no vault yet; "ready": there is one. */
  vault: "unknown" | "none" | "ready"
  locked: boolean
  hasPin: boolean
  /** The PIN also works after the browser restarts. */
  pinKept?: boolean
  syncing: boolean
  lastSync: number
  error: string | null
  /** The master password was changed on another device: unlock with the new one. */
  rekeyed: boolean
  count: number
  /** The account has another vault than this browser's (with [theirs] items): keep which? */
  merge: { theirs: number } | null
}

/** What a page's content script may know: titles only, never secrets. */
export type Brief = { id: string; title: string; sub: string; host: string; totp: boolean; reprompt: boolean; passkeys: number }

export type PageInfo = {
  locked: boolean
  signedIn: boolean
  inlineMenu: boolean
  menuOnFocus: boolean
  savePrompts: boolean
  autofillOnLoad: boolean
  passkeys: boolean
  logins: number
  bar: string | null
}

/** What the content script fills into a form. */
/** Which pages a login belongs to: each frame checks its own address before filling. */
export type FillMatch = { uris: string[]; uriMatch: Record<string, UriMatch>; def: UriMatch }

export type FillData =
  | { kind: "login"; username: string; password: string; totp: string; match: FillMatch }
  | { kind: "totp"; totp: string; match: FillMatch }
  | { kind: "card"; card: Record<string, string> }
  | { kind: "identity"; fields: Record<string, string> }
  | { kind: "text"; value: string }

export type MenuKind = "login" | "newpw" | "totp" | "card" | "identity"

export async function send<T = unknown>(m: Record<string, unknown>): Promise<T> {
  const r = (await browser.runtime.sendMessage(m)) as { ok: boolean; v?: T; error?: string } | undefined
  if (!r) throw new Error("devh Pass isn't running")
  if (!r.ok) throw new Error(r.error || "Something went wrong")
  return r.v as T
}

export type { Item, Settings }
