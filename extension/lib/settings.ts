import type { UriMatch } from "./model"
import type { GenOptions } from "./gen"
import { DEFAULT_GEN } from "./gen"

export type Settings = {
  /** Minutes without use before the vault locks; 0 = only when the browser closes. */
  lockMinutes: number
  lockOnSleep: boolean
  inlineMenu: boolean
  /** Show the in-field menu as soon as a login field gets focus (else only on the icon). */
  menuOnFocus: boolean
  savePrompts: boolean
  autofillOnLoad: boolean
  copyTotp: boolean
  /** Seconds before copied secrets are cleared; 0 = never. */
  clearClipboard: number
  defaultMatch: UriMatch
  passkeys: boolean
  favicons: boolean
  neverDomains: string[]
  theme: "system" | "light" | "dark"
  gen: GenOptions
}

export const DEFAULT_SETTINGS: Settings = {
  lockMinutes: 30,
  lockOnSleep: true,
  inlineMenu: true,
  menuOnFocus: true,
  savePrompts: true,
  autofillOnLoad: false,
  copyTotp: true,
  clearClipboard: 60,
  defaultMatch: "DOMAIN",
  passkeys: true,
  favicons: true,
  neverDomains: [],
  theme: "system",
  gen: DEFAULT_GEN,
}
