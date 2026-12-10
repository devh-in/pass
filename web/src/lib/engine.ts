// The vault engine (shared with the extension, ../extension/lib/core.ts) on this site: encrypted records in
// localStorage, the unlocked key in this tab's memory only, and the session cookie for pass.devh.in.
import { configure, Engine, type Area } from "@core/core"

const PREFIX = "pass:"

function lsArea(): Area {
  const keys = (k: string | string[]) => (Array.isArray(k) ? k : [k])
  return {
    async get(k) {
      const out: Record<string, unknown> = {}
      for (const key of keys(k)) {
        const v = localStorage.getItem(PREFIX + key)
        if (v != null) out[key] = JSON.parse(v)
      }
      return out
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) localStorage.setItem(PREFIX + k, JSON.stringify(v))
    },
    async remove(k) {
      for (const key of keys(k)) localStorage.removeItem(PREFIX + key)
    },
  }
}

function memoryArea(): Area {
  const m = new Map<string, unknown>()
  const keys = (k: string | string[]) => (Array.isArray(k) ? k : [k])
  return {
    async get(k) {
      return Object.fromEntries(keys(k).filter((x) => m.has(x)).map((x) => [x, m.get(x)]))
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) m.set(k, v)
    },
    async remove(k) {
      for (const key of keys(k)) m.delete(key)
    },
  }
}

configure({
  local: lsArea(),
  session: memoryArea(),
  base: "",
  // the session cookie; non-GET requests carry x-pass (the server's CSRF check)
  request: (url, init) =>
    fetch(url, { ...init, credentials: "same-origin", headers: { ...(init.headers as Record<string, string>), "x-pass": "1" } }),
})

export const engine = new Engine()
