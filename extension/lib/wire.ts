// The sync wire format (see server/src/format.rs): big-endian, records stay encrypted.
import type { Kdf } from "./crypto"

export type Keys = { vaultId: string; kdf: Kdf; wrappedKey: string }
export type Header = { rev: number; keys?: Keys; full?: boolean }
export type WireRecord = { id: string; rev: number; updated: number; deleted: boolean; blob: Uint8Array }
export type PushHeader = { vaultId: string; keys?: Keys }

const enc = new TextEncoder()
const dec = new TextDecoder()

export function decodeVault(buf: ArrayBuffer): { header: Header; records: WireRecord[] } {
  const b = new Uint8Array(buf)
  const v = new DataView(buf)
  if (dec.decode(b.subarray(0, 4)) !== "PSV1") throw new Error("Not a vault")
  let at = 4
  const hl = v.getUint32(at)
  at += 4
  const header = JSON.parse(dec.decode(b.subarray(at, at + hl))) as Header
  at += hl
  const n = v.getUint32(at)
  at += 4
  const records: WireRecord[] = []
  for (let i = 0; i < n; i++) {
    const il = v.getUint16(at)
    at += 2
    const id = dec.decode(b.subarray(at, at + il))
    at += il
    const rev = Number(v.getBigUint64(at))
    at += 8
    const updated = Number(v.getBigInt64(at))
    at += 8
    const deleted = (b[at] & 1) === 1
    at += 1
    const bl = v.getUint32(at)
    at += 4
    records.push({ id, rev, updated, deleted, blob: b.slice(at, at + bl) })
    at += bl
  }
  return { header, records }
}

/** A PSP1 push body; each record's rev is the server revision this device last saw (0 = new). */
export function encodePush(header: PushHeader, records: WireRecord[]): Uint8Array {
  const h = enc.encode(JSON.stringify(header))
  const ids = records.map((r) => enc.encode(r.id))
  let size = 4 + 4 + h.length + 4
  records.forEach((r, i) => (size += 2 + ids[i].length + 8 + 8 + 1 + 4 + (r.deleted ? 0 : r.blob.length)))
  const out = new Uint8Array(size)
  const v = new DataView(out.buffer)
  out.set(enc.encode("PSP1"))
  let at = 4
  v.setUint32(at, h.length)
  at += 4
  out.set(h, at)
  at += h.length
  v.setUint32(at, records.length)
  at += 4
  records.forEach((r, i) => {
    v.setUint16(at, ids[i].length)
    at += 2
    out.set(ids[i], at)
    at += ids[i].length
    v.setBigUint64(at, BigInt(r.rev))
    at += 8
    v.setBigInt64(at, BigInt(r.updated))
    at += 8
    out[at] = r.deleted ? 1 : 0
    at += 1
    const blob = r.deleted ? new Uint8Array() : r.blob
    v.setUint32(at, blob.length)
    at += 4
    out.set(blob, at)
    at += blob.length
  })
  return out
}
