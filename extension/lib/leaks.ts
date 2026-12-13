import type { Item } from "@/lib/model"

async function sha1(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(s))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase()
}

/**
 * How many times a password appears in known breaches (Have I Been Pwned).
 * Only the first 5 characters of its SHA-1 hash leave the device (k-anonymity); the match happens here.
 */
async function pwned(pw: string): Promise<number> {
  const h = await sha1(pw)
  const r = await fetch(`https://api.pwnedpasswords.com/range/${h.slice(0, 5)}`, { headers: { "Add-Padding": "true" }, signal: AbortSignal.timeout(15000) })
  if (!r.ok) throw new Error(`breach check failed (${r.status})`)
  const rest = h.slice(5)
  for (const line of (await r.text()).split("\n")) {
    const [suffix, n] = line.trim().split(":")
    if (suffix === rest) return Number(n) || 0
  }
  return 0
}

/** Checks each distinct login password once, four at a time; item id → times seen in breaches (only those > 0). */
export async function checkLeaks(items: Item[], onProgress?: (done: number, of: number) => void): Promise<Map<string, number>> {
  const logins = items.filter((i) => !i.deletedAt && i.password)
  const distinct = [...new Set(logins.map((i) => i.password!))]
  const counts = new Map<string, number>()
  let done = 0
  const queue = [...distinct]
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let pw = queue.shift(); pw !== undefined; pw = queue.shift()) {
        counts.set(pw, await pwned(pw))
        onProgress?.(++done, distinct.length)
      }
    })
  )
  const out = new Map<string, number>()
  for (const i of logins) {
    const n = counts.get(i.password!) ?? 0
    if (n > 0) out.set(i.id, n)
  }
  return out
}
