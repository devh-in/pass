// RFC 6238 codes from a base32 secret, an otpauth:// URI or steam://, like the app's Totp.kt.
export type Totp = { secret: Uint8Array; digits: number; period: number; algo: "SHA-1" | "SHA-256" | "SHA-512"; steam: boolean }

function base32(s: string): Uint8Array {
  const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
  const clean = s.toUpperCase().replace(/[\s=-]/g, "")
  let buf = 0
  let bits = 0
  const out: number[] = []
  for (const c of clean) {
    const v = a.indexOf(c)
    if (v < 0) throw new Error("bad base32")
    buf = ((buf << 5) | v) & 0xffff
    bits += 5
    if (bits >= 8) {
      out.push((buf >> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return new Uint8Array(out)
}

export function parseTotp(raw: string): Totp | null {
  try {
    const s = raw.trim()
    if (!s) return null
    let t: Totp
    if (/^otpauth:\/\//i.test(s)) {
      const u = new URL(s)
      const al = (u.searchParams.get("algorithm") || "").toUpperCase()
      t = {
        secret: base32(u.searchParams.get("secret") || ""),
        digits: Number(u.searchParams.get("digits")) || 6,
        period: Number(u.searchParams.get("period")) || 30,
        algo: al === "SHA256" ? "SHA-256" : al === "SHA512" ? "SHA-512" : "SHA-1",
        steam: false,
      }
    } else if (/^steam:\/\//i.test(s)) {
      t = { secret: base32(s.slice(8)), digits: 5, period: 30, algo: "SHA-1", steam: true }
    } else {
      t = { secret: base32(s), digits: 6, period: 30, algo: "SHA-1", steam: false }
    }
    return t.secret.length ? t : null
  } catch {
    return null
  }
}

export async function totpCode(t: Totp, now = Date.now()): Promise<string> {
  const counter = Math.floor(now / 1000 / t.period)
  const msg = new Uint8Array(8)
  new DataView(msg.buffer).setBigUint64(0, BigInt(counter))
  const key = await crypto.subtle.importKey("raw", t.secret as BufferSource, { name: "HMAC", hash: t.algo }, false, ["sign"])
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg))
  const o = h[h.length - 1] & 0xf
  let bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]
  if (t.steam) {
    const chars = "23456789BCDFGHJKMNPQRTVWXY"
    let s = ""
    for (let i = 0; i < 5; i++) {
      s += chars[bin % chars.length]
      bin = Math.floor(bin / chars.length)
    }
    return s
  }
  return String(bin % 10 ** t.digits).padStart(t.digits, "0")
}

export const remaining = (t: Totp, now = Date.now()) => t.period - (Math.floor(now / 1000) % t.period)
