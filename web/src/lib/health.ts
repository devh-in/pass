import type { Item } from "@/lib/model"
import { kindOf } from "@/lib/model"

/** A rough strength score, 0 (very weak) to 4 (strong). Runs locally. */
export function strength(pw: string): number {
  if (!pw) return 0
  const lower = pw.toLowerCase()
  if (COMMON.has(lower) || /^(.)\1+$/.test(pw) || /^(0123456789|1234567890|abcdefghij|qwertyuiop)/.test(lower)) return 0
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z\d]/].filter((r) => r.test(pw)).length
  const unique = new Set(pw).size
  let s = 0
  if (pw.length >= 8) s++
  if (pw.length >= 12) s++
  if (pw.length >= 16) s++
  if (classes >= 3) s++
  if (unique < pw.length / 3) s--
  if (/^[a-z]+\d{1,4}[!@#$.]?$/i.test(pw) && pw.length < 14) s = Math.min(s, 1) // word + digits
  return Math.max(0, Math.min(4, s))
}

const COMMON = new Set(
  "123456 123456789 12345678 password qwerty 12345 1234567 111111 123123 abc123 password1 1234 iloveyou 000000 qwerty123 1q2w3e4r admin welcome monkey dragon letmein football sunshine princess passw0rd master login 654321 superman 1qaz2wsx 7777777 121212 baseball shadow trustno1 india123 india@123 password@123 welcome@123 admin@123 pass@123".split(
    " "
  )
)

export type Health = { weak: Set<string>; reused: Map<string, number>; total: number }

/** Logins with a password: which are weak, which share a password with others. */
export function analyze(items: Item[]): Health {
  const logins = items.filter((i) => kindOf(i) === "LOGIN" && i.password)
  const by = new Map<string, string[]>()
  for (const i of logins) by.set(i.password!, [...(by.get(i.password!) ?? []), i.id])
  const reused = new Map<string, number>()
  for (const ids of by.values()) if (ids.length > 1) for (const id of ids) reused.set(id, ids.length)
  return { weak: new Set(logins.filter((i) => strength(i.password!) <= 1).map((i) => i.id)), reused, total: logins.length }
}

async function sha1(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(s))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase()
}

/**
 * How many times a password appears in known breaches (Have I Been Pwned).
 * Only the first 5 characters of its SHA-1 hash leave the device (k-anonymity);
 * the match happens here.
 */
export async function pwned(pw: string): Promise<number> {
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

/** Checks each distinct password once; id → times seen in breaches (only those > 0). */
export async function checkLeaks(items: Item[], onProgress?: (done: number, of: number) => void): Promise<Map<string, number>> {
  const logins = items.filter((i) => kindOf(i) === "LOGIN" && i.password)
  const distinct = [...new Set(logins.map((i) => i.password!))]
  const counts = new Map<string, number>()
  let done = 0
  // A few at a time.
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
