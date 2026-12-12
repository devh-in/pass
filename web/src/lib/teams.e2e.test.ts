// End-to-end check of Pass for teams against a local server (PASS_E2E=http://127.0.0.1:18903, see PLAN).
import { expect, mock, test } from "bun:test"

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
mock.module(import.meta.dir + "/engine.ts", () => ({ engine: E }))

const keys: Record<string, CryptoKey> = {}
async function as(u: "a" | "b" | "c") {
  keys[u] ??= await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
  E.key = keys[u]
  E.tok = `s${u}.sec${u}`
  // fresh module state per user (myKeys caches)
  return (await import(`./teams.ts?u=${u}`)) as typeof import("./teams")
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
  await A.saveItem(c, { id: "", title: "AWS root", username: "root", password: "hunter2" })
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

  // A removes C → re-key; B still reads, C's old wrap no longer matches
  const A2 = await as("a")
  c = (await A2.listCollections()).list.find((x) => x.id === id)!
  await A2.removeMember(c, "cacct", false)
  c = (await A2.listCollections()).list.find((x) => x.id === id)!
  expect(c.gen).toBe(2)
  const B2 = await as("b")
  cb = (await B2.listCollections()).list.find((x) => x.id === id)!
  expect((await B2.items(cb))[0].item.password).toBe("changed")
  const C2 = await as("c")
  expect((await C2.listCollections()).list.find((x) => x.id === id)).toBeUndefined()
  // the server holds no plaintext
  const raw = await (await fetch(`${BASE}/api/collections/${id}/items`, { headers: { authorization: "Bearer sb.secb" } })).text()
  expect(raw.includes("changed") || raw.includes("AWS")).toBe(false)
})
