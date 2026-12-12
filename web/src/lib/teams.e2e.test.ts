// End-to-end check of Pass for teams against a local server (PASS_E2E=http://127.0.0.1:18903, see PLAN).
import { expect, test } from "bun:test"

const BASE = process.env.PASS_E2E
const E: { key: CryptoKey | null; tok: string; api: (p: string, i?: RequestInit) => Promise<Response> } = {
  key: null,
  tok: "",
  async api(p, i = {}) {
    const r = await fetch(BASE + p, { ...i, headers: { ...(i.headers as Record<string, string>), authorization: `Bearer ${E.tok}` } })
    if (!r.ok) {
      const e = new Error(`${r.status}`) as Error & { code?: string }
      e.code = ((await r.json().catch(() => ({}))) as { error?: string }).error
      throw e
    }
    return r
  },
}

const keys: Record<string, CryptoKey> = {}
async function as(u: "a" | "b" | "c") {
  keys[u] ??= await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
  E.key = keys[u]
  E.tok = `s${u}.sec${u}`
  // fresh module state per user (myKeys caches)
  const T = (await import(`../../../extension/lib/teams.ts?u=${u}`)) as typeof import("../../../extension/lib/teams")
  T.bindEngine(E)
  return T
}

test.skipIf(!BASE)("share, edit, view-only, remove + rekey", async () => {
  const B0 = await as("b")
  await B0.myKeys("bacct")
  const C0 = await as("c")
  await C0.myKeys("cacct")

  const A = await as("a")
  await A.myKeys("aacct")
  const id = await A.createCollection("aacct", "Ops logins")
  let c = (await A.listCollections()).list.find((x) => x.id === id)!
  expect(c.name).toBe("Ops logins")
  await A.saveItem(c, { id: "", title: "AWS root", username: "root", password: "hunter2", uris: ["https://console.aws.amazon.com"] })
  await A.addMember(c, "b@t.test", "editor")
  await A.addMember(c, "c@t.test", "viewer")

  const B = await as("b")
  let cb = (await B.listCollections()).list.find((x) => x.id === id)!
  expect(cb.name).toBe("Ops logins")
  const its = await B.items(cb)
  expect(its[0].item.password).toBe("hunter2")
  await B.saveItem(cb, { ...its[0].item, password: "changed" })

  const C = await as("c")
  const cc = (await C.listCollections()).list.find((x) => x.id === id)!
  expect((await C.items(cc))[0].item.password).toBe("changed")
  await expect(C.saveItem(cc, { id: "", title: "nope" })).rejects.toMatchObject({ code: "read_only" })
  await expect(C.addMember(cc, "a@t.test", "viewer")).rejects.toMatchObject({ code: "not_manager" })
  const cview = await C.sharedItems()
  expect(cview[0].sharedRole).toBe("viewer")
  await expect(C.saveShared({ ...cview[0], password: "x" })).rejects.toThrow("only view")

  // A removes C → re-key; B still reads, C's old wrap no longer matches
  const A2 = await as("a")
  c = (await A2.listCollections()).list.find((x) => x.id === id)!
  await A2.removeMember(c, "cacct", false)
  c = (await A2.listCollections()).list.find((x) => x.id === id)!
  expect(c.gen).toBe(2)
  const B2 = await as("b")
  cb = (await B2.listCollections()).list.find((x) => x.id === id)!
  expect((await B2.items(cb))[0].item.password).toBe("changed")
  // what the extension's autofill sees
  const { loginsFor } = await import("../../../extension/lib/match")
  const fill = loginsFor(await B2.sharedItems(), "https://signin.aws.amazon.com/login")
  expect(fill.map((i) => [i.password, i.folder])).toEqual([["changed", "Ops logins"]])
  expect(fill[0].id.startsWith(`s~${id}~`)).toBe(true)
  // editing from the extension (an editor): saved back to the collection, folder kept, history kept
  const saved = await B2.saveShared({ ...fill[0], password: "fromext" })
  expect([saved.id, saved.folder, saved.sharedRole]).toEqual([fill[0].id, "Ops logins", "editor"])
  const A3 = await as("a")
  c = (await A3.listCollections()).list.find((x) => x.id === id)!
  const back = (await A3.items(c))[0].item
  expect([back.password, back.folder, back.history?.[0]?.password, (back as { sharedRole?: string }).sharedRole]).toEqual(["fromext", undefined, "changed", undefined])
  await A3.saveItem(c, { id: "", title: "temp", password: "t" })
  const B3 = await as("b")
  const temp = (await B3.sharedItems()).find((i) => i.title === "temp")!
  await B3.deleteShared(temp.id)
  expect((await B3.sharedItems()).map((i) => i.title)).toEqual(["AWS root"])
  const C2 = await as("c")
  expect((await C2.listCollections()).list.find((x) => x.id === id)).toBeUndefined()
  // the server holds no plaintext
  const raw = await (await fetch(`${BASE}/api/collections/${id}/items`, { headers: { authorization: "Bearer sb.secb" } })).text()
  expect(raw.includes("changed") || raw.includes("AWS")).toBe(false)
})
