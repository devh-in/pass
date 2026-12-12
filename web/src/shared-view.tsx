import * as React from "react"
import { toast } from "sonner"

import { Brand } from "@/App"
import { AddI as Plus, BackI as ArrowLeft, CopyI as Copy, TeamI as Users, TrashI as Trash2 } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Spinner } from "@/components/ui/spinner"
import type { Me } from "@/lib/api"
import { engine } from "@/lib/engine"
import type { Item } from "@/lib/model"
import * as T from "@/lib/teams"
import { cn } from "@/lib/utils"

const ROLE_TEXT: Record<T.Role, string> = { owner: "Owner", manager: "Manager", editor: "Can edit", viewer: "Can view" }

const ERRORS: Record<string, string> = {
  no_pass_account: "That address has no devh Pass account yet. Ask them to open Pass once.",
  no_keys: "They need to unlock Pass once before you can share with them.",
  share_not_allowed: "Your workspace doesn't allow sharing with that person.",
  read_only: "You can only view this collection.",
  stale: "Someone changed this collection meanwhile. Reloaded; try again.",
  members_changed: "The people changed meanwhile. Reloaded; try again.",
  not_manager: "Only the owner and managers can do that.",
}

function say(e: unknown) {
  const code = (e as { code?: string })?.code ?? ""
  toast.error(ERRORS[code] ?? (e instanceof Error ? e.message : String(e)))
}

function copy(text: string, what: string) {
  void navigator.clipboard.writeText(text)
  toast.success(`${what} copied`)
}

export function SharedView({ me, onBack }: { me: Me; onBack: () => void }) {
  const [list, setList] = React.useState<T.Collection[] | null>(null)
  const [sel, setSel] = React.useState<string | null>(null)
  const [name, setName] = React.useState("")
  const load = React.useCallback(async () => {
    try {
      await T.myKeys(me.account)
      setList((await T.listCollections()).list)
    } catch (e) {
      say(e)
      setList([])
    }
  }, [me.account])
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load() sets state after its awaits
    void load()
  }, [load])
  const current = list?.find((c) => c.id === sel) ?? null

  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    try {
      const id = await T.createCollection(me.account, name.trim())
      setName("")
      await load()
      setSel(id)
    } catch (x) {
      say(x)
    }
  }

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex items-center gap-3 border-b px-4 py-2.5">
        <Button variant="ghost" size="icon-sm" onClick={onBack} title="Back to my vault">
          <ArrowLeft size={17} />
        </Button>
        <Brand className="shrink-0" />
        <span className="text-sm text-muted-foreground">Shared</span>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav className={cn("w-full shrink-0 space-y-1 overflow-y-auto border-r p-3 md:w-64", current && "hidden md:block")}>
          <form onSubmit={create} className="mb-3 flex gap-1.5">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="New shared collection" className="h-8" />
            <Button size="icon-sm" type="submit" title="Create">
              <Plus size={16} />
            </Button>
          </form>
          {list === null ? (
            <Spinner />
          ) : list.length === 0 ? (
            <p className="px-1 text-sm text-muted-foreground">
              Share passwords with your team: make a collection, add items and people. Everything stays end-to-end encrypted.
            </p>
          ) : (
            list.map((c) => (
              <button
                key={c.id}
                onClick={() => setSel(c.id)}
                className={cn("flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-muted", sel === c.id && "bg-muted font-medium")}
              >
                <Users size={16} className="shrink-0 text-muted-foreground" />
                <span className="flex-1 truncate">{c.name}</span>
                <span className="text-xs text-muted-foreground">{c.members}</span>
              </button>
            ))
          )}
        </nav>
        {current ? <CollectionPane key={current.id + current.gen} me={me} c={current} onBack={() => setSel(null)} reload={load} /> : null}
      </div>
    </div>
  )
}

function CollectionPane({ me, c, onBack, reload }: { me: Me; c: T.Collection; onBack: () => void; reload: () => Promise<void> }) {
  const [items, setItems] = React.useState<T.Shared[] | null>(null)
  const [people, setPeople] = React.useState<T.Member[] | null>(null)
  const [editing, setEditing] = React.useState<Item | null>(null)
  const [tab, setTab] = React.useState<"items" | "people">("items")
  const canEdit = c.role !== "viewer"
  const canManage = c.role === "owner" || c.role === "manager"

  const load = React.useCallback(async () => {
    if (!c.key) return
    try {
      const [i, p] = await Promise.all([T.items(c), T.members(c)])
      setItems(i)
      setPeople(p)
    } catch (e) {
      say(e)
    }
  }, [c])
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load() sets state after its awaits
    void load()
  }, [load])

  const act = async (f: () => Promise<unknown>, ok?: string) => {
    try {
      await f()
      if (ok) toast.success(ok)
    } catch (e) {
      say(e)
      await reload()
      return
    }
    await reload()
    await load()
  }

  if (!c.key) return <div className="p-6 text-sm text-muted-foreground">This collection can't be opened on this account (its key was made for another key pair).</div>

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-y-auto">
      <div className="flex items-center gap-2 border-b px-4 py-2">
        <Button variant="ghost" size="icon-sm" className="md:hidden" onClick={onBack}>
          <ArrowLeft size={17} />
        </Button>
        <h2 className="flex-1 truncate font-medium">{c.name}</h2>
        <span className="text-xs text-muted-foreground">{ROLE_TEXT[c.role]}</span>
        {c.role === "owner" ? (
          <Button
            variant="ghost"
            size="icon-sm"
            title="Delete collection"
            onClick={() => confirm(`Delete "${c.name}" and everything in it, for everyone?`) && void act(() => T.deleteCollection(c), "Deleted")}
          >
            <Trash2 size={16} />
          </Button>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => confirm(`Leave "${c.name}"?`) && void act(() => T.removeMember(c, me.account, true), "Left")}>
            Leave
          </Button>
        )}
      </div>
      <div className="flex gap-1 border-b px-3 py-1.5">
        {(["items", "people"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={cn("rounded-full px-3 py-1 text-xs", tab === t ? "bg-primary text-primary-foreground" : "bg-muted")}>
            {t === "items" ? `Items ${items?.length ?? ""}` : `People ${people?.length ?? ""}`}
          </button>
        ))}
      </div>
      {tab === "items" ? (
        <div className="space-y-3 p-4">
          {canEdit && !editing ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => setEditing({ id: "", kind: "LOGIN", title: "", username: "", password: "", uris: [""], notes: "" })}>
                <Plus size={15} /> New item
              </Button>
              <CopyFromVault onPick={(i) => void act(() => T.saveItem(c, { ...i, id: "", favorite: false, folder: undefined, passkeys: undefined }), "Copied into the collection")} />
            </div>
          ) : null}
          {editing ? (
            <SharedEditor
              item={editing}
              onCancel={() => setEditing(null)}
              onSave={(i) =>
                void act(async () => {
                  await T.saveItem(c, i)
                  setEditing(null)
                }, "Saved")
              }
            />
          ) : null}
          {items === null ? (
            <Spinner />
          ) : items.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing here yet.</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {items.map(({ id, item }) => (
                <li key={id} className="flex items-center gap-2 px-3 py-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{item.title || "Untitled"}</div>
                    <div className="truncate text-xs text-muted-foreground">{[item.username, item.uris?.[0]].filter(Boolean).join(" · ")}</div>
                  </div>
                  {item.username ? (
                    <Button variant="ghost" size="sm" onClick={() => copy(item.username!, "Username")}>
                      User
                    </Button>
                  ) : null}
                  {item.password ? (
                    <Button variant="ghost" size="sm" onClick={() => copy(item.password!, "Password")}>
                      <Copy size={14} /> Password
                    </Button>
                  ) : null}
                  {canEdit ? (
                    <>
                      <Button variant="ghost" size="sm" onClick={() => setEditing(item)}>
                        Edit
                      </Button>
                      <Button variant="ghost" size="icon-sm" title="Delete" onClick={() => confirm(`Delete "${item.title}"?`) && void act(() => T.deleteItem(c, id), "Deleted")}>
                        <Trash2 size={15} />
                      </Button>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <People c={c} people={people} canManage={canManage} act={act} />
      )}
    </div>
  )
}

function People({ c, people, canManage, act }: { c: T.Collection; people: T.Member[] | null; canManage: boolean; act: (f: () => Promise<unknown>, ok?: string) => Promise<void> }) {
  const [email, setEmail] = React.useState("")
  const [role, setRole] = React.useState<T.Role>("editor")
  const add = (e: React.FormEvent) => {
    e.preventDefault()
    if (!email.trim()) return
    void act(async () => {
      await T.addMember(c, email.trim(), role)
      setEmail("")
    }, "Added")
  }
  const roles: T.Role[] = c.role === "owner" ? ["manager", "editor", "viewer"] : ["editor", "viewer"]
  return (
    <div className="space-y-3 p-4">
      {canManage ? (
        <form onSubmit={add} className="flex flex-wrap gap-2">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" className="h-8 max-w-xs" />
          <select value={role} onChange={(e) => setRole(e.target.value as T.Role)} className="h-8 rounded-md border bg-background px-2 text-sm">
            {roles.map((r) => (
              <option key={r} value={r}>
                {ROLE_TEXT[r]}
              </option>
            ))}
          </select>
          <Button size="sm" type="submit">
            Add
          </Button>
        </form>
      ) : null}
      {people === null ? (
        <Spinner />
      ) : (
        <ul className="divide-y rounded-lg border">
          {people.map((p) => (
            <li key={p.account} className="flex items-center gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate">
                {p.emails[0] ?? p.account}
                {p.me ? <span className="text-muted-foreground"> (you)</span> : null}
              </span>
              {canManage && p.role !== "owner" && !p.me && (p.role !== "manager" || c.role === "owner") ? (
                <>
                  <select
                    value={p.role}
                    onChange={(e) => void act(() => T.setRole(c, p.account, e.target.value as T.Role), "Changed")}
                    className="h-7 rounded-md border bg-background px-1.5 text-xs"
                  >
                    {roles.map((r) => (
                      <option key={r} value={r}>
                        {ROLE_TEXT[r]}
                      </option>
                    ))}
                  </select>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => confirm(`Remove ${p.emails[0] ?? p.account}? The collection gets a new key.`) && void act(() => T.removeMember(c, p.account, false), "Removed")}
                  >
                    Remove
                  </Button>
                </>
              ) : (
                <span className="text-xs text-muted-foreground">{ROLE_TEXT[p.role]}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">
        People you add get their own copy of the collection's key, encrypted to them. Removing someone gives the collection a new key, so new and changed items stay out of their reach.
      </p>
    </div>
  )
}

function CopyFromVault({ onPick }: { onPick: (i: Item) => void }) {
  const mine = [...engine.items.values()].filter((i) => !(i as { deletedAt?: number }).deletedAt) as unknown as Item[]
  if (!mine.length) return null
  return (
    <select
      value=""
      onChange={(e) => {
        const i = mine.find((x) => x.id === e.target.value)
        if (i) onPick(i)
      }}
      className="h-8 max-w-xs rounded-md border bg-background px-2 text-sm"
    >
      <option value="">Copy an item from my vault…</option>
      {mine
        .slice()
        .sort((a, b) => (a.title ?? "").localeCompare(b.title ?? ""))
        .map((i) => (
          <option key={i.id} value={i.id}>
            {i.title || "Untitled"}
          </option>
        ))}
    </select>
  )
}

function SharedEditor({ item, onSave, onCancel }: { item: Item; onSave: (i: Item) => void; onCancel: () => void }) {
  const [it, setIt] = React.useState<Item>(item)
  const set = (p: Partial<Item>) => setIt((x) => ({ ...x, ...p }))
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onSave({ ...it, title: it.title?.trim() || "Untitled", uris: (it.uris ?? []).map((u) => u.trim()).filter(Boolean), updated: Date.now() })
      }}
      className="grid max-w-lg gap-2 rounded-lg border p-3"
    >
      <Input value={it.title ?? ""} onChange={(e) => set({ title: e.target.value })} placeholder="Title" autoFocus />
      <Input value={it.username ?? ""} onChange={(e) => set({ username: e.target.value })} placeholder="Username or email" autoComplete="off" />
      <Input value={it.password ?? ""} onChange={(e) => set({ password: e.target.value })} placeholder="Password" type="password" autoComplete="new-password" />
      <Input value={it.uris?.[0] ?? ""} onChange={(e) => set({ uris: [e.target.value, ...(it.uris ?? []).slice(1)] })} placeholder="Website" />
      <Textarea value={it.notes ?? ""} onChange={(e) => set({ notes: e.target.value })} placeholder="Notes" rows={3} />
      <div className="flex gap-2">
        <Button size="sm" type="submit">
          Save
        </Button>
        <Button size="sm" variant="ghost" type="button" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
