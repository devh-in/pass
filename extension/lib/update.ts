import { browser } from "wxt/browser"
import { PUBLIC } from "@/lib/msg"

/** A newer release than the one running, for builds that can't update themselves (Chrome, loaded unpacked). */
export type Update = { version: string }

const EVERY = 12 * 3600_000

/** Firefox builds update through addons.mozilla.org or pass.devh.in's update manifest; only Chrome needs telling. */
export const needsNotice = !import.meta.env.FIREFOX

function newer(a: string, b: string) {
  const x = a.split(".").map(Number)
  const y = b.split(".").map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d > 0
  }
  return false
}

/** Asks pass.devh.in for the latest release at most twice a day and remembers it in storage.local "update". */
export async function checkUpdate(force = false) {
  if (!needsNotice) return
  const { updateChecked = 0 } = (await browser.storage.local.get("updateChecked")) as { updateChecked?: number }
  if (!force && Date.now() - updateChecked < EVERY) return
  try {
    const r = await fetch(`${PUBLIC}/api/extension`, { cache: "no-store" })
    if (!r.ok) return
    const { version } = (await r.json()) as { version?: string }
    const mine = browser.runtime.getManifest().version
    const update: Update | null = typeof version === "string" && newer(version, mine) ? { version } : null
    await browser.storage.local.set({ update, updateChecked: Date.now() })
  } catch {
    /* offline: try again next tick */
  }
}
