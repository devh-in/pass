// Opens the synced vault in the browser. The vault key lives only in this tab's memory.
import { itemAad, META_AAD, META_ID, open, unlockVaultKey, unpackJson } from "./crypto"
import type { Item, Meta } from "./model"
import type { Header, WireRecord } from "./wire"

export type Opened = { items: Item[]; trash: Item[]; meta: Meta; rev: number; failed: number; verify: (password: string) => Promise<boolean> }

export async function openVault(password: string, header: Header, records: WireRecord[]): Promise<Opened> {
  if (!header.keys) throw new Error("No vault has been uploaded yet")
  const key = await unlockVaultKey(password, header.keys.kdf, header.keys.wrappedKey)
  const all: Item[] = []
  let meta: Meta = {}
  let failed = 0
  await Promise.all(
    records.map(async (r) => {
      if (r.deleted || r.blob.length === 0) return
      try {
        if (r.id === META_ID) meta = await unpackJson<Meta>(await open(key, r.blob, META_AAD))
        else if (!r.id.startsWith("snap:")) all.push(await unpackJson<Item>(await open(key, r.blob, itemAad(r.id))))
      } catch {
        failed++
      }
    })
  )
  return {
    items: all.filter((i) => !i.deletedAt).sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0)),
    trash: all.filter((i) => i.deletedAt),
    meta,
    rev: header.rev,
    failed,
    verify: async (pw: string) => {
      try {
        await unlockVaultKey(pw, header.keys!.kdf, header.keys!.wrappedKey)
        return true
      } catch {
        return false
      }
    },
  }
}
