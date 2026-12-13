import * as React from "react"
import { browser } from "wxt/browser"
import { send } from "@/lib/msg"
import { hostOf, kindOf, LABELS, SENSITIVE, shownWalletField, subtitle, wf, type Field, type Item, type Kind, type UriMatch } from "@/lib/model"
import { loginsFor } from "@/lib/match"
import { generate, strength, DEFAULT_GEN } from "@/lib/gen"
import { uuid } from "@/lib/b64u"
import { cn } from "@/lib/utils"
import { copy, useTotp, type VaultData } from "@/components/hooks"
import { Button, Favicon, Input, Secret, ago } from "@/components/ui"
import {
  AddI, BackI, CardI, CopyI, EyeI, EyeOffI, IdI, KeyI, LinkI, NoteI, PasskeyI, RefreshI, SearchI, StarI, TrashI, TwoFaI, UserI, AllI, BankI, WalletI, SshI, AlertI, LeakI,
} from "@/components/icons"
import { StrengthBar } from "./App"
import { checkLeaks } from "@/lib/leaks"
import type { Settings } from "@/lib/settings"

type Props = { data: VaultData; url: string; onChange: () => void }

const useSettings = () => {
  const [s, setS] = React.useState<Settings | null>(null)
  React.useEffect(() => void send<Settings>({ t: "settings" }).then(setS).catch(() => {}), [])
  return s
}

// ---------- this site ----------

export function SiteView({ data, url, onChange }: Props) {
  const settings = useSettings()
  const [open, setOpen] = React.useState<string | null>(null)
  const [adding, setAdding] = React.useState(false)
  const host = hostOf(url)
  const logins = React.useMemo(() => loginsFor(data.items, url, settings?.defaultMatch ?? "DOMAIN"), [data.items, url, settings?.defaultMatch])
  const item = open ? data.items.find((i) => i.id === open) : null
  if (item) return <Detail item={item} data={data} onBack={() => setOpen(null)} onChange={onChange} url={url} />
  if (adding)
    return <Editor item={{ id: uuid(), kind: "LOGIN", title: host, uris: url.startsWith("http") ? [new URL(url).origin] : [] }} data={data} onDone={() => (setAdding(false), onChange())} isNew />
  const cards = data.items.filter((i) => !i.deletedAt && kindOf(i) === "CARD").slice(0, 4)
  return (
    <div className="p-3">
      <div className="mb-2 flex items-center gap-2 px-1">
        <Favicon host={host} show={settings?.favicons} className="size-6" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{host || "This page"}</span>
        {/^https?:/.test(url) && (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <AddI size={14} /> Add login
          </Button>
        )}
      </div>
      {logins.length ? (
        <div className="flex flex-col">
          {logins.map((i) => (
            <Row key={i.id} item={i} favicons={settings?.favicons} onOpen={() => setOpen(i.id)} fill />
          ))}
        </div>
      ) : (
        <p className="px-1 py-6 text-center text-sm text-muted-foreground">{/^https?:/.test(url) ? "No logins saved for this site yet." : "Open a website to see its logins here."}</p>
      )}
      {cards.length > 0 && /^https?:/.test(url) && (
        <>
          <h3 className="mt-4 mb-1 px-1 text-xs font-medium text-muted-foreground">Cards</h3>
          {cards.map((i) => (
            <Row key={i.id} item={i} favicons={false} onOpen={() => setOpen(i.id)} fill />
          ))}
        </>
      )}
    </div>
  )
}

// ---------- the whole vault ----------

type Filter = "all" | "fav" | Kind | "totp" | "passkeys" | "weak" | "reused" | "leaked" | "trash"
const FILTERS: [Filter, string, React.ReactNode][] = [
  ["all", "All", <AllI key="1" size={14} />],
  ["fav", "Favourites", <StarI key="2" size={14} />],
  ["LOGIN", "Logins", <KeyI key="3" size={14} />],
  ["totp", "2FA", <TwoFaI key="4" size={14} />],
  ["passkeys", "Passkeys", <PasskeyI key="5" size={14} />],
  ["CARD", "Cards", <CardI key="6" size={14} />],
  ["UPI", "UPI", <WalletI key="7" size={14} />],
  ["BANK", "Banks", <BankI key="8" size={14} />],
  ["ID", "IDs", <IdI key="9" size={14} />],
  ["IDENTITY", "Identities", <UserI key="10" size={14} />],
  ["NOTE", "Notes", <NoteI key="11" size={14} />],
  ["SSH", "SSH", <SshI key="12" size={14} />],
  ["weak", "Weak", <AlertI key="13" size={14} />],
  ["reused", "Reused", <RefreshI key="14" size={14} />],
  ["leaked", "Leaked", <LeakI key="16" size={14} />],
  ["trash", "Trash", <TrashI key="15" size={14} />],
]

export function VaultView({ data, url, onChange }: Props) {
  const settings = useSettings()
  const [q, setQ] = React.useState("")
  const [filter, setFilter] = React.useState<Filter>("all")
  const [folder, setFolder] = React.useState("")
  const [open, setOpen] = React.useState<string | null>(null)
  const [adding, setAdding] = React.useState<Kind | null>(null)
  const [picker, setPicker] = React.useState(false)
  const searchRef = React.useRef<HTMLInputElement>(null)
  // Leak check results for this popup session: item id → times seen in breaches.
  const [leaks, setLeaks] = React.useState<Map<string, number> | null>(null)
  const [leakProgress, setLeakProgress] = React.useState<[number, number] | null>(null)
  const [leakErr, setLeakErr] = React.useState("")
  const runLeakCheck = async () => {
    setLeakErr("")
    setLeakProgress([0, 0])
    try {
      setLeaks(await checkLeaks(data.items, (d, of) => setLeakProgress([d, of])))
    } catch (e) {
      setLeakErr(e instanceof Error && e.name === "TimeoutError" ? "The breach check didn't answer in time. Try again." : e instanceof Error ? e.message : String(e))
    } finally {
      setLeakProgress(null)
    }
  }

  const reused = React.useMemo(() => {
    const n = new Map<string, number>()
    for (const i of data.items) if (!i.deletedAt && i.password) n.set(i.password, (n.get(i.password) ?? 0) + 1)
    return n
  }, [data.items])
  const folders = React.useMemo(() => [...new Set([...(data.meta.folders ?? []), ...data.items.map((i) => i.folder ?? "").filter(Boolean)])].sort(), [data])

  const list = React.useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    return data.items
      .filter((i) => (filter === "trash" ? !!i.deletedAt : !i.deletedAt))
      .filter((i) => {
        switch (filter) {
          case "all":
          case "trash":
            return true
          case "fav":
            return i.favorite
          case "totp":
            return !!i.totp
          case "passkeys":
            return !!i.passkeys?.length
          case "weak":
            return !!i.password && strength(i.password) <= 1
          case "reused":
            return !!i.password && (reused.get(i.password) ?? 0) > 1
          case "leaked":
            return !!leaks?.has(i.id)
          default:
            return kindOf(i) === filter
        }
      })
      .filter((i) => !folder || i.folder === folder)
      .filter((i) => {
        if (!words.length) return true
        const hay = [i.title, i.username, subtitle(i), ...(i.uris ?? []), i.notes, i.folder, ...(i.fields ?? []).map((f) => (f.hidden ? f.name : `${f.name} ${f.value}`))].join(" ").toLowerCase()
        return words.every((w) => hay.includes(w))
      })
      .sort(
        (a, b) =>
          (filter === "leaked" ? (leaks?.get(b.id) ?? 0) - (leaks?.get(a.id) ?? 0) : 0) ||
          (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) ||
          (a.title ?? "").localeCompare(b.title ?? "", undefined, { sensitivity: "base" })
      )
  }, [data.items, q, filter, folder, reused, leaks])

  React.useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "/" && document.activeElement?.tagName !== "INPUT") {
        e.preventDefault()
        searchRef.current?.focus()
      }
    }
    addEventListener("keydown", k)
    return () => removeEventListener("keydown", k)
  }, [])

  const item = open ? data.items.find((i) => i.id === open) : null
  if (item) return <Detail item={item} data={data} onBack={() => setOpen(null)} onChange={onChange} url={url} />
  if (adding) return <Editor item={{ id: uuid(), kind: adding, folder }} data={data} onDone={() => (setAdding(null), onChange())} isNew />

  return (
    <div className="flex flex-col">
      <div className="sticky top-0 z-10 flex flex-col gap-2 border-b bg-background p-3">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <SearchI size={15} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground" />
            <Input ref={searchRef} autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${data.items.filter((i) => !i.deletedAt).length} items`} className="pl-8" />
          </div>
          <div className="relative">
            <Button size="icon" variant="outline" title="New item" onClick={() => setPicker(!picker)}>
              <AddI size={16} />
            </Button>
            {picker && (
              <div className="absolute top-9 right-0 z-20 w-40 rounded-lg border bg-popover p-1 shadow-lg">
                {(["LOGIN", "CARD", "IDENTITY", "NOTE"] as Kind[]).map((k) => (
                  <button key={k} className="w-full rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-muted" onClick={() => (setPicker(false), setAdding(k))}>
                    {{ LOGIN: "Login", CARD: "Card", IDENTITY: "Identity", NOTE: "Secure note" }[k as "LOGIN"]}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="-mx-3 flex gap-1 overflow-x-auto px-3 [scrollbar-width:none]">
          {FILTERS.map(([id, label, icon]) => (
            <button
              key={id}
              onClick={() => setFilter(id)}
              className={cn("flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs", filter === id ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted")}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>
        {folders.length > 0 && (
          <select value={folder} onChange={(e) => setFolder(e.target.value)} className="h-8 rounded-lg border bg-background px-2 text-xs">
            <option value="">All folders</option>
            {folders.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        )}
      </div>
      <div className="p-2">
        {filter === "leaked" && (
          <div className="mb-2 rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
            {leakProgress ? (
              <p>
                Checking {leakProgress[1] ? `${leakProgress[0]} of ${leakProgress[1]}` : ""} passwords…
              </p>
            ) : (
              <>
                <p>
                  {leaks
                    ? leaks.size
                      ? `${leaks.size} ${leaks.size === 1 ? "login uses a password" : "logins use passwords"} found in known data breaches. Change ${leaks.size === 1 ? "it" : "them"} first.`
                      : "None of your passwords were found in known data breaches."
                    : "Check your passwords against known data breaches (Have I Been Pwned). Only the first 5 characters of each password's hash leave this device."}
                </p>
                {leakErr && <p className="mt-1 text-destructive">{leakErr}</p>}
                <Button size="sm" variant="outline" className="mt-2" onClick={() => void runLeakCheck()}>
                  {leaks ? "Check again" : "Check for leaked passwords"}
                </Button>
              </>
            )}
          </div>
        )}
        {list.length ? (
          list.slice(0, 300).map((i) => <Row key={i.id} item={i} favicons={settings?.favicons} onOpen={() => setOpen(i.id)} leaked={leaks?.get(i.id)} />)
        ) : filter === "leaked" ? null : (
          <p className="py-10 text-center text-sm text-muted-foreground">Nothing here.</p>
        )}
        {list.length > 300 && <p className="py-2 text-center text-xs text-muted-foreground">Showing 300 of {list.length}. Search to narrow it down.</p>}
        {data.failed > 0 && <p className="py-2 text-center text-xs text-muted-foreground">{data.failed} items couldn't be opened.</p>}
      </div>
    </div>
  )
}

// ---------- a row ----------

function kindIcon(i: Item) {
  switch (kindOf(i)) {
    case "CARD":
      return <CardI size={16} />
    case "NOTE":
      return <NoteI size={16} />
    case "IDENTITY":
      return <UserI size={16} />
    case "UPI":
      return <WalletI size={16} />
    case "BANK":
      return <BankI size={16} />
    case "ID":
      return <IdI size={16} />
    case "SSH":
      return <SshI size={16} />
    default:
      return <KeyI size={16} />
  }
}

function Row({ item, onOpen, favicons, fill, leaked }: { item: Item; onOpen: () => void; favicons?: boolean; fill?: boolean; leaked?: number }) {
  const [err, setErr] = React.useState("")
  const host = hostOf(item.uris?.find((u) => !u.startsWith("androidapp://")) ?? "")
  const k = kindOf(item)
  const doFill = async () => {
    if (item.reprompt) return onOpen()
    try {
      await send({ t: "fill", id: item.id })
      window.close()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }
  return (
    <div className="group flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-muted/70">
      <button onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
        {k === "LOGIN" ? <Favicon host={host} show={favicons} /> : <span className="grid size-7 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">{kindIcon(item)}</span>}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1 truncate text-sm font-medium">
            {item.title || host || "Untitled"}
            {item.favorite && <StarI size={11} className="shrink-0 text-amber-500" />}
            {!!item.passkeys?.length && <PasskeyI size={11} className="shrink-0 text-muted-foreground" />}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {leaked ? <span className="text-destructive">Seen in {leaked.toLocaleString()} breaches · </span> : null}
            {err || subtitle(item)}
          </span>
        </span>
      </button>
      {k === "LOGIN" && !item.reprompt && (
        <span className="flex shrink-0 gap-0.5 opacity-70 group-hover:opacity-100">
          {item.username && (
            <IconBtn title="Copy username" onClick={() => void copy(item.username!, false)}>
              <UserI size={15} />
            </IconBtn>
          )}
          {item.password && (
            <IconBtn title="Copy password" onClick={() => void copy(item.password!)}>
              <CopyI size={15} />
            </IconBtn>
          )}
          {item.totp && <TotpBtn secret={item.totp} />}
        </span>
      )}
      {fill && (k === "LOGIN" || k === "CARD") && (
        <Button size="sm" onClick={doFill}>
          Fill
        </Button>
      )}
    </div>
  )
}

function IconBtn({ children, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const [done, setDone] = React.useState(false)
  return (
    <button
      {...p}
      onClick={(e) => {
        p.onClick?.(e)
        setDone(true)
        setTimeout(() => setDone(false), 900)
      }}
      className={cn("grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground", done && "text-primary")}
    >
      {children}
    </button>
  )
}

function TotpBtn({ secret }: { secret: string }) {
  const t = useTotp(secret)
  if (!t) return null
  return (
    <IconBtn title={`Copy code ${t.code}`} onClick={() => void copy(t.code)}>
      <TwoFaI size={15} />
    </IconBtn>
  )
}

// ---------- details ----------

function useReprompt(item: Item) {
  const [ok, setOk] = React.useState(!item.reprompt)
  return [ok, () => setOk(true)] as const
}

function Detail({ item, data, onBack, onChange, url }: { item: Item; data: VaultData; onBack: () => void; onChange: () => void; url: string }) {
  const [editing, setEditing] = React.useState(false)
  const [ok, pass] = useReprompt(item)
  const k = kindOf(item)
  const totp = useTotp(ok ? item.totp : undefined)
  if (editing) return <Editor item={item} data={data} onDone={() => (setEditing(false), onChange())} />
  const save = (p: Partial<Item>) => void send({ t: "save", item: { ...item, ...p } }).then(onChange)
  const fillable = k === "LOGIN" && loginsFor([item], url).length > 0
  return (
    <div className="flex flex-col">
      <div className="sticky top-0 z-10 flex items-center gap-1 border-b bg-background px-2 py-2">
        <Button variant="ghost" size="icon" onClick={onBack}>
          <BackI size={16} />
        </Button>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{item.title || "Untitled"}</span>
        {!item.deletedAt && (
          <>
            {!item.sharedRole && (
              <Button variant="ghost" size="icon" title={item.favorite ? "Unfavourite" : "Favourite"} onClick={() => save({ favorite: !item.favorite })}>
                <StarI size={16} className={cn(item.favorite && "fill-amber-400 text-amber-500")} />
              </Button>
            )}
            {!item.wallet && ok && item.sharedRole !== "viewer" && (
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                Edit
              </Button>
            )}
          </>
        )}
      </div>
      {!ok ? (
        <RepromptGate onOk={pass} />
      ) : (
        <div className="flex flex-col gap-1 p-3">
          {fillable && !item.deletedAt && (
            <Button className="mb-2" onClick={() => void send({ t: "fill", id: item.id }).then(() => window.close())}>
              Fill on this page
            </Button>
          )}
          {item.username && <FieldRow label="Username" value={item.username} />}
          {item.password && <FieldRow label="Password" value={item.password} secret mono extra={<StrengthBar value={strength(item.password)} />} />}
          {totp && <FieldRow label={`2FA code · ${totp.left}s`} value={totp.code} mono />}
          {(item.uris ?? []).map((u, n) => (
            <FieldRow key={n} label={n === 0 ? "Website" : `Website ${n + 1}`} value={u} link={/^https?:/.test(u) ? u : undefined} />
          ))}
          {(item.passkeys ?? []).map((p) => (
            <div key={p.credentialId} className="flex items-center gap-2.5 rounded-lg border px-3 py-2">
              <PasskeyI size={16} className="text-primary" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">Passkey · {p.rpId}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {p.userName || p.userDisplayName} · made {ago(p.created ?? 0)}
                </span>
              </span>
              {!item.deletedAt && (
                <Button variant="ghost" size="icon" title="Delete passkey" onClick={() => confirm("Delete this passkey? You won't be able to sign in with it any more.") && save({ passkeys: item.passkeys!.filter((x) => x !== p) })}>
                  <TrashI size={15} />
                </Button>
              )}
            </div>
          ))}
          {item.card &&
            Object.entries(item.card)
              .filter(([, v]) => v)
              .map(([k2, v]) => <FieldRow key={k2} label={{ holder: "Holder", number: "Number", expMonth: "Month", expYear: "Year", code: "Security code", brand: "Brand" }[k2] ?? k2} value={v} secret={k2 === "number" || k2 === "code"} mono />)}
          {item.wallet &&
            Object.entries(item.wallet.fields ?? {})
              .filter(([k2, v]) => v && shownWalletField(k2))
              .map(([k2, v]) => <FieldRow key={k2} label={LABELS[k2] ?? k2} value={v} secret={SENSITIVE.has(k2)} mono={SENSITIVE.has(k2)} />)}
          {(item.fields ?? []).map((f, n) => (
            <FieldRow key={n} label={f.name || "Field"} value={f.value} secret={f.hidden} />
          ))}
          {item.notes && (
            <div className="rounded-lg border px-3 py-2">
              <div className="text-xs text-muted-foreground">Notes</div>
              <pre className="mt-0.5 font-sans text-sm whitespace-pre-wrap">{item.notes}</pre>
            </div>
          )}
          {item.wallet && <p className="px-1 pt-1 text-xs text-muted-foreground">Wallet entries are edited on your phone, where the card stack and bank features use them. {wf(item, "kotakData") || wf(item, "sliceData") ? "Balances show on pass.devh.in." : ""}</p>}
          {!!item.history?.length && <History list={item.history} />}
          <p className="px-1 pt-2 text-[11px] text-muted-foreground">
            {item.folder ? `${item.folder} · ` : ""}Updated {ago(item.updated ?? 0)} · Made {ago(item.created ?? 0)}
          </p>
          <div className="mt-2 flex gap-2">
            {item.deletedAt ? (
              <>
                <Button variant="outline" className="flex-1" onClick={() => void send({ t: "restore", id: item.id }).then(onChange)}>
                  Restore
                </Button>
                <Button variant="danger" className="flex-1" onClick={() => confirm("Delete for good, on every device?") && void send({ t: "purge", id: item.id }).then(() => (onChange(), onBack()))}>
                  Delete forever
                </Button>
              </>
            ) : item.sharedRole === "viewer" ? (
              <p className="flex-1 text-center text-xs text-muted-foreground">Shared with you to view ({item.folder})</p>
            ) : item.sharedRole ? (
              <Button variant="danger" className="flex-1" onClick={() => confirm(`Delete for everyone in "${item.folder}"?`) && void send({ t: "trash", id: item.id }).then(() => (onChange(), onBack()))}>
                <TrashI size={15} /> Delete from {item.folder}
              </Button>
            ) : (
              <Button variant="danger" className="flex-1" onClick={() => void send({ t: "trash", id: item.id }).then(() => (onChange(), onBack()))}>
                <TrashI size={15} /> Move to trash
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function History({ list }: { list: { password: string; changed: number }[] }) {
  const [open, setOpen] = React.useState(false)
  return (
    <div className="rounded-lg border px-3 py-2">
      <button className="w-full text-left text-xs text-muted-foreground" onClick={() => setOpen(!open)}>
        Password history ({list.length})
      </button>
      {open &&
        list.map((h, n) => (
          <div key={n} className="mt-1.5 flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-mono text-xs">{h.password}</span>
            <span className="text-[11px] text-muted-foreground">{ago(h.changed)}</span>
            <IconBtn title="Copy" onClick={() => void copy(h.password)}>
              <CopyI size={13} />
            </IconBtn>
          </div>
        ))}
    </div>
  )
}

function FieldRow({ label, value, secret, mono, link, extra }: { label: string; value: string; secret?: boolean; mono?: boolean; link?: string; extra?: React.ReactNode }) {
  const [show, setShow] = React.useState(!secret)
  return (
    <div className="group rounded-lg border px-3 py-2">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-xs text-muted-foreground">{label}</div>
          <div className={cn("truncate text-sm", mono && "font-mono")}>{show ? value : "•".repeat(Math.min(14, value.length || 8))}</div>
        </div>
        {secret && (
          <IconBtn title={show ? "Hide" : "Show"} onClick={() => setShow(!show)}>
            {show ? <EyeOffI size={15} /> : <EyeI size={15} />}
          </IconBtn>
        )}
        {link && (
          <IconBtn title="Open" onClick={() => void browser.tabs.create({ url: link })}>
            <LinkI size={15} />
          </IconBtn>
        )}
        <IconBtn title="Copy" onClick={() => void copy(value, !!secret || label.startsWith("2FA"))}>
          <CopyI size={15} />
        </IconBtn>
      </div>
      {extra && show && <div className="mt-1.5">{extra}</div>}
    </div>
  )
}

function RepromptGate({ onOk }: { onOk: () => void }) {
  const [pw, setPw] = React.useState("")
  const [err, setErr] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const go = async () => {
    setBusy(true)
    const ok = await send<boolean>({ t: "verify", pw }).catch(() => false)
    setBusy(false)
    if (ok) onOk()
    else setErr(true)
  }
  return (
    <div className="flex flex-col gap-3 p-5">
      <p className="text-sm text-muted-foreground">This item asks for your master password first.</p>
      <Secret value={pw} onChange={(v) => (setPw(v), setErr(false))} autoFocus placeholder="Master password" onEnter={go} />
      {err && <p className="text-xs text-destructive">That's not it.</p>}
      <Button onClick={go} busy={busy} disabled={!pw}>
        Show
      </Button>
    </div>
  )
}

// ---------- editing ----------

const MATCHES: [UriMatch, string][] = [
  ["DEFAULT", "Default"],
  ["DOMAIN", "Base domain"],
  ["HOST", "Host"],
  ["STARTS_WITH", "Starts with"],
  ["EXACT", "Exact"],
  ["REGEX", "Regular expression"],
  ["NEVER", "Never"],
]

function Editor({ item: start, data, onDone, isNew }: { item: Item; data: VaultData; onDone: () => void; isNew?: boolean }) {
  const [it, setIt] = React.useState<Item>(start)
  const [busy, setBusy] = React.useState(false)
  const [err, setErr] = React.useState("")
  const k = kindOf(it)
  const set = (p: Partial<Item>) => setIt((x) => ({ ...x, ...p }))
  const folders = [...new Set([...(data.meta.folders ?? []), ...data.items.map((i) => i.folder ?? "").filter(Boolean)])]
  const save = async () => {
    if (!it.title?.trim() && !it.username && !(it.uris ?? []).length) return setErr("Give it a name")
    setBusy(true)
    try {
      const uris = (it.uris ?? []).map((u) => u.trim()).filter(Boolean)
      const fields = (it.fields ?? []).filter((f) => f.name || f.value)
      await send({ t: "save", item: { ...it, uris, fields, title: it.title?.trim() || hostOf(uris[0] ?? "") || it.username } })
      onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }
  const card = it.card ?? {}
  return (
    <div className="flex flex-col">
      <div className="sticky top-0 z-10 flex items-center gap-1 border-b bg-background px-2 py-2">
        <Button variant="ghost" size="icon" onClick={onDone}>
          <BackI size={16} />
        </Button>
        <span className="flex-1 text-sm font-semibold">{isNew ? "New " + ({ LOGIN: "login", CARD: "card", IDENTITY: "identity", NOTE: "note" } as Record<string, string>)[k] : "Edit"}</span>
        <Button size="sm" onClick={save} busy={busy}>
          Save
        </Button>
      </div>
      <div className="flex flex-col gap-3 p-3">
        <L label="Name">
          <Input value={it.title ?? ""} onChange={(e) => set({ title: e.target.value })} autoFocus={isNew} />
        </L>
        {k === "LOGIN" && (
          <>
            <L label="Username">
              <Input value={it.username ?? ""} onChange={(e) => set({ username: e.target.value })} autoComplete="off" spellCheck={false} />
            </L>
            <L label="Password">
              <div className="flex gap-1.5">
                <Secret className="flex-1" value={it.password ?? ""} onChange={(v) => set({ password: v })} />
                <Button variant="outline" size="icon" title="Generate" onClick={async () => set({ password: await send<string>({ t: "generate" }).catch(() => generate(DEFAULT_GEN)) })}>
                  <RefreshI size={15} />
                </Button>
              </div>
              {it.password && (
                <div className="mt-1.5">
                  <StrengthBar value={strength(it.password)} />
                </div>
              )}
            </L>
            <L label="2FA secret or otpauth:// link">
              <Input value={it.totp ?? ""} onChange={(e) => set({ totp: e.target.value })} className="font-mono" spellCheck={false} />
            </L>
            <L label="Websites">
              <div className="flex flex-col gap-1.5">
                {[...(it.uris ?? []), ""].map((u, n) => (
                  <div key={n} className="flex gap-1.5">
                    <Input
                      value={u}
                      placeholder="https://"
                      onChange={(e) => {
                        const uris = [...(it.uris ?? [])]
                        uris[n] = e.target.value
                        set({ uris })
                      }}
                    />
                    {u && (
                      <select
                        title="Match detection"
                        value={it.uriMatch?.[u] ?? "DEFAULT"}
                        onChange={(e) => set({ uriMatch: { ...(it.uriMatch ?? {}), [u]: e.target.value as UriMatch } })}
                        className="h-9 w-24 rounded-lg border bg-background px-1 text-xs"
                      >
                        {MATCHES.map(([m, l]) => (
                          <option key={m} value={m}>
                            {l}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                ))}
              </div>
            </L>
          </>
        )}
        {k === "CARD" && !it.wallet && (
          <>
            {(
              [
                ["holder", "Cardholder"],
                ["number", "Number"],
                ["expMonth", "Expiry month"],
                ["expYear", "Expiry year"],
                ["code", "Security code"],
                ["brand", "Brand"],
              ] as const
            ).map(([f, l]) => (
              <L key={f} label={l}>
                <Input value={card[f] ?? ""} onChange={(e) => set({ card: { ...card, [f]: e.target.value } })} className={f === "number" || f === "code" ? "font-mono" : ""} />
              </L>
            ))}
          </>
        )}
        {k === "IDENTITY" && (it.fields ?? []).length === 0 && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => set({ fields: ["First name", "Last name", "Email", "Phone", "Address", "City", "State", "Postal code", "Country", "Company"].map((name) => ({ name, value: "" })) })}
          >
            Add the usual fields
          </Button>
        )}
        <Fields fields={it.fields ?? []} onChange={(fields) => set({ fields })} />
        <L label="Notes">
          <textarea value={it.notes ?? ""} onChange={(e) => set({ notes: e.target.value })} rows={k === "NOTE" ? 8 : 3} className="w-full rounded-lg border bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-ring" />
        </L>
        <L label="Folder">
          <Input list="folders" value={it.folder ?? ""} onChange={(e) => set({ folder: e.target.value })} />
          <datalist id="folders">
            {folders.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
        </L>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={!!it.favorite} onChange={(e) => set({ favorite: e.target.checked })} /> Favourite
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={!!it.reprompt} onChange={(e) => set({ reprompt: e.target.checked })} /> Ask for the master password before showing or filling
        </label>
        {err && <p className="text-xs text-destructive">{err}</p>}
      </div>
    </div>
  )
}

function Fields({ fields, onChange }: { fields: Field[]; onChange: (f: Field[]) => void }) {
  const up = (n: number, p: Partial<Field>) => onChange(fields.map((f, i) => (i === n ? { ...f, ...p } : f)))
  return (
    <div className="flex flex-col gap-1.5">
      {fields.map((f, n) => (
        <div key={n} className="flex gap-1.5">
          <Input value={f.name} placeholder="Name" onChange={(e) => up(n, { name: e.target.value })} className="w-28" />
          <Input value={f.value} placeholder="Value" type={f.hidden ? "password" : "text"} onChange={(e) => up(n, { value: e.target.value })} />
          <Button variant="ghost" size="icon" title={f.hidden ? "Hidden" : "Shown"} onClick={() => up(n, { hidden: !f.hidden })}>
            {f.hidden ? <EyeOffI size={14} /> : <EyeI size={14} />}
          </Button>
          <Button variant="ghost" size="icon" onClick={() => onChange(fields.filter((_, i) => i !== n))}>
            <TrashI size={14} />
          </Button>
        </div>
      ))}
      <Button variant="ghost" size="sm" className="self-start" onClick={() => onChange([...fields, { name: "", value: "" }])}>
        <AddI size={14} /> Custom field
      </Button>
    </div>
  )
}

function L({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-xs text-muted-foreground">{label}</div>
      {children}
    </div>
  )
}

