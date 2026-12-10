// A software WebAuthn authenticator, the same as the app's Passkeys.kt: ES256 keys kept (encrypted) in the vault,
// attestation "none", flags user-present + user-verified + backup-eligible/backed-up.
import { b64u, b64ud } from "./b64u"
import type { Passkey } from "./model"

const AAGUID = new Uint8Array([0x5e, 0x77, 0x31, 0x1e, 0x7a, 0x11, 0x4e, 0x70, 0x8a, 0x55, 0x3c, 0x0d, 0xe1, 0x5e, 0x77, 0x01])
const enc = new TextEncoder()

/** navigator.credentials options with every buffer as base64url (see webauthn.content.ts). */
export type CreateOptions = {
  rp: { id?: string; name?: string }
  user: { id: string; name?: string; displayName?: string }
  challenge: string
  pubKeyCredParams?: { type: string; alg: number }[]
  excludeCredentials?: { id: string }[]
  authenticatorSelection?: { residentKey?: string; userVerification?: string; authenticatorAttachment?: string }
}
export type GetOptions = { rpId?: string; challenge: string; allowCredentials?: { id: string }[]; userVerification?: string }

export type CreateResult = {
  id: string
  clientDataJSON: string
  attestationObject: string
  authenticatorData: string
  publicKey: string
  publicKeyAlgorithm: number
  transports: string[]
}
export type GetResult = { id: string; clientDataJSON: string; authenticatorData: string; signature: string; userHandle: string }

const cat = (...a: Uint8Array[]) => {
  const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0))
  let at = 0
  for (const x of a) {
    out.set(x, at)
    at += x.length
  }
  return out
}
const sha256 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource))

const cbor = {
  head(major: number, v: number): Uint8Array {
    const m = major << 5
    if (v < 24) return new Uint8Array([m | v])
    if (v < 0x100) return new Uint8Array([m | 24, v])
    if (v < 0x10000) return new Uint8Array([m | 25, v >> 8, v & 0xff])
    return new Uint8Array([m | 26, (v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff])
  },
  int: (v: number) => (v >= 0 ? cbor.head(0, v) : cbor.head(1, -1 - v)),
  bytes: (b: Uint8Array) => cat(cbor.head(2, b.length), b),
  text: (s: string) => {
    const b = enc.encode(s)
    return cat(cbor.head(3, b.length), b)
  },
  map: (e: [Uint8Array, Uint8Array][]) => cat(cbor.head(5, e.length), ...e.flat()),
}

export const sameId = (a: string, b: string) => {
  try {
    return b64u(b64ud(a)) === b64u(b64ud(b))
  } catch {
    return false
  }
}

export function clientData(type: "webauthn.create" | "webauthn.get", challenge: string, origin: string, crossOrigin: boolean): Uint8Array {
  return enc.encode(JSON.stringify({ type, challenge, origin, crossOrigin }))
}

export function supportsEs256(o: CreateOptions): boolean {
  return !o.pubKeyCredParams?.length || o.pubKeyCredParams.some((p) => p.alg === -7)
}

export async function create(o: CreateOptions, rpId: string, origin: string, crossOrigin: boolean): Promise<{ passkey: Passkey; result: CreateResult }> {
  const kp = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey))
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", kp.publicKey))
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey))
  const credId = crypto.getRandomValues(new Uint8Array(16))
  const cose = cbor.map([
    [cbor.int(1), cbor.int(2)],
    [cbor.int(3), cbor.int(-7)],
    [cbor.int(-1), cbor.int(1)],
    [cbor.int(-2), cbor.bytes(raw.subarray(1, 33))],
    [cbor.int(-3), cbor.bytes(raw.subarray(33, 65))],
  ])
  const authData = cat(await sha256(enc.encode(rpId)), new Uint8Array([0x5d, 0, 0, 0, 0]), AAGUID, new Uint8Array([0, credId.length]), credId, cose)
  const att = cbor.map([
    [cbor.text("fmt"), cbor.text("none")],
    [cbor.text("attStmt"), cbor.map([])],
    [cbor.text("authData"), cbor.bytes(authData)],
  ])
  const id = b64u(credId)
  const now = Date.now()
  return {
    passkey: {
      credentialId: id,
      rpId,
      userHandle: o.user.id,
      userName: o.user.name ?? "",
      userDisplayName: o.user.displayName ?? "",
      privateKey: b64u(pkcs8),
      counter: 0,
      created: now,
      lastUsed: now,
    },
    result: {
      id,
      clientDataJSON: b64u(clientData("webauthn.create", o.challenge, origin, crossOrigin)),
      attestationObject: b64u(att),
      authenticatorData: b64u(authData),
      publicKey: b64u(spki),
      publicKeyAlgorithm: -7,
      transports: ["internal", "hybrid"],
    },
  }
}

/** ECDSA from WebCrypto is r ‖ s; WebAuthn wants it DER-encoded. */
function der(sig: Uint8Array): Uint8Array {
  const int = (b: Uint8Array) => {
    let i = 0
    while (i < b.length - 1 && b[i] === 0) i++
    let v = b.subarray(i)
    if (v[0] & 0x80) v = cat(new Uint8Array([0]), v)
    return cat(new Uint8Array([0x02, v.length]), v)
  }
  const body = cat(int(sig.subarray(0, 32)), int(sig.subarray(32)))
  return cat(new Uint8Array([0x30, body.length]), body)
}

/** The signature counter to send next. A passkey that has always said 0 keeps saying 0 (synced passkeys,
 * what sites expect). One that came with a count (Bitwarden counts) must keep going up or the site refuses it
 * as a clone: seconds since 1970 go up on every device without having to sync first. */
export function nextCounter(pk: Passkey): number {
  const c = pk.counter ?? 0
  return c > 0 ? Math.min(0xffffffff, Math.max(c + 1, Math.floor(Date.now() / 1000))) : 0
}

export async function assert(pk: Passkey, challenge: string, origin: string, crossOrigin: boolean, counter = 0): Promise<GetResult> {
  const n = new Uint8Array([0x1d, 0, 0, 0, 0])
  new DataView(n.buffer).setUint32(1, counter)
  const authData = cat(await sha256(enc.encode(pk.rpId)), n)
  const cd = clientData("webauthn.get", challenge, origin, crossOrigin)
  const key = await crypto.subtle.importKey("pkcs8", b64ud(pk.privateKey) as BufferSource, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, cat(authData, await sha256(cd)) as BufferSource))
  return {
    id: pk.credentialId,
    clientDataJSON: b64u(cd),
    authenticatorData: b64u(authData),
    signature: b64u(der(sig)),
    userHandle: pk.userHandle ?? "",
  }
}
