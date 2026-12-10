// The extension's engine: the shared core (see core.ts) on browser.storage, with a bearer token.
import { browser } from "wxt/browser"
import { configure, Engine } from "./core"
import { PUBLIC } from "./msg"

configure({
  local: browser.storage.local,
  session: browser.storage.session,
  base: PUBLIC,
  request: (url, init, token) => fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` } }),
})

export * from "./core"
export const engine = new Engine()
