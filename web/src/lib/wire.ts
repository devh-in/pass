// The sync wire format (see server/src/format.rs): big-endian, records stay encrypted.
export type Keys = { vaultId: string; kdf: import("./crypto").Kdf; wrappedKey: string }
export type Header = { rev: number; keys?: Keys; full?: boolean }
export type WireRecord = { id: string; rev: number; updated: number; deleted: boolean; blob: Uint8Array }

const dec = new TextDecoder()

export function decodeVault(buf: ArrayBuffer): { header: Header; records: WireRecord[] } {
  const b = new Uint8Array(buf)
  const v = new DataView(buf)
  let at: number
  const magic = dec.decode(b.subarray(0, 4))
  if (magic !== "PSV1") throw new Error("Not a vault")
  at = 4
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
    records.push({ id, rev, updated, deleted, blob: b.subarray(at, at + bl) })
    at += bl
  }
  return { header, records }
}
