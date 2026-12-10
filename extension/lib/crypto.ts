// The vault's crypto, byte-compatible with the Android app (dev.sexywallet.pw.PwCrypto):
//  - master key = Argon2id(master password, kdf.salt, m KiB, t, p) → 32 bytes
//  - vault key  = AES-256-GCM-open(master key, wrappedKey, AAD "sexywallet:vaultkey:v1")
//  - each item  = iv(12) ‖ AES-GCM(vault key, plain, AAD "sexywallet:item:v1:<id>")
//    plain is 0x01 ‖ deflate-raw(JSON) (compressed, then encrypted), or bare JSON for items written before that.
import { argon2id } from "hash-wasm"

export type Kdf = { alg?: string; m?: number; t?: number; p?: number; salt: string }

export const WRAP_AAD = "sexywallet:vaultkey:v1"
export const META_AAD = "sexywallet:meta:v1"
export const itemAad = (id: string) => `sexywallet:item:v1:${id}`
export const META_ID = "~meta"

const enc = new TextEncoder()
const dec = new TextDecoder()

export function b64d(s: string): Uint8Array {
  const t = s.replace(/-/g, "+").replace(/_/g, "/")
  const bin = atob(t + "===".slice((t.length + 3) % 4))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function b64(b: Uint8Array): string {
  let s = ""
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}

export async function deriveMasterKey(password: string, kdf: Kdf): Promise<Uint8Array> {
  return argon2id({
    password: enc.encode(password),
    salt: b64d(kdf.salt),
    memorySize: kdf.m ?? 48 * 1024,
    iterations: kdf.t ?? 3,
    parallelism: kdf.p ?? 2,
    hashLength: 32,
    outputType: "binary",
  })
}

export async function aesKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"])
}

export async function open(key: CryptoKey, blob: Uint8Array, aad: string): Promise<Uint8Array> {
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: blob.subarray(0, 12) as BufferSource, additionalData: enc.encode(aad), tagLength: 128 },
    key,
    blob.subarray(12) as BufferSource
  )
  return new Uint8Array(pt)
}

export async function seal(key: CryptoKey, plain: Uint8Array, aad: string): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(aad), tagLength: 128 },
    key,
    plain as BufferSource
  )
  const out = new Uint8Array(12 + ct.byteLength)
  out.set(iv)
  out.set(new Uint8Array(ct), 12)
  return out
}

async function pipe(data: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const s = new Blob([data as BlobPart]).stream().pipeThrough(stream)
  return new Uint8Array(await new Response(s).arrayBuffer())
}

export const deflate = (b: Uint8Array) => pipe(b, new CompressionStream("deflate-raw"))
export const inflate = (b: Uint8Array) => pipe(b, new DecompressionStream("deflate-raw"))

/** Plain bytes of a sealed JSON value: compressed (0x01 ‖ deflate-raw) or legacy bare JSON. */
export async function unpackJson<T>(plain: Uint8Array): Promise<T> {
  const bytes = plain[0] === 1 ? await inflate(plain.subarray(1)) : plain
  return JSON.parse(dec.decode(bytes)) as T
}

export async function packJson(v: unknown): Promise<Uint8Array> {
  const z = await deflate(enc.encode(JSON.stringify(v)))
  const out = new Uint8Array(z.length + 1)
  out[0] = 1
  out.set(z, 1)
  return out
}

/** The raw vault key, unwrapped with the master password. Throws WrongPassword. */
export async function unwrapRaw(password: string, kdf: Kdf, wrappedKey: string): Promise<Uint8Array> {
  const mk = await deriveMasterKey(password, kdf)
  try {
    return await open(await aesKey(mk), b64d(wrappedKey), WRAP_AAD)
  } catch {
    throw new WrongPassword()
  } finally {
    mk.fill(0)
  }
}

/** Unwraps the vault key with the master password. Throws WrongPassword. */
export async function unlockVaultKey(password: string, kdf: Kdf, wrappedKey: string): Promise<CryptoKey> {
  const mk = await deriveMasterKey(password, kdf)
  let vk: Uint8Array
  try {
    vk = await open(await aesKey(mk), b64d(wrappedKey), WRAP_AAD)
  } catch {
    throw new WrongPassword()
  } finally {
    mk.fill(0)
  }
  const k = await aesKey(vk)
  vk.fill(0)
  return k
}

export class WrongPassword extends Error {
  constructor() {
    super("That's not the master password")
  }
}
