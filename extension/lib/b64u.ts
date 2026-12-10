export function b64u(b: Uint8Array | ArrayBuffer): string {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b)
  let s = ""
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000))
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

export function b64ud(s: string): Uint8Array {
  const t = s.replace(/-/g, "+").replace(/_/g, "/")
  const bin = atob(t + "===".slice((t.length + 3) % 4))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export const randomId = (n = 16) => b64u(crypto.getRandomValues(new Uint8Array(n)))

export function uuid(): string {
  return crypto.randomUUID()
}
