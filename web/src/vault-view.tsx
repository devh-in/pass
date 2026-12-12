import * as React from "react"
import { toast } from "sonner"

import type { Me } from "@/lib/api"
import type { Status } from "@core/msg"
import type { Item as CoreItem } from "@core/model"
import { DEFAULT_GEN, generate } from "@core/gen"
import { engine } from "@/lib/engine"
import { Textarea } from "@/components/ui/textarea"
import type { Opened } from "@/lib/vault"
import { hostOf, isApp, kindOf, LABELS, SENSITIVE, shownWalletField, subtitle, wf, type Item, type Kind } from "@/lib/model"
import { parseTotp, remaining, totpCode } from "@/lib/totp"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  AllI, BackI, BankI, CardI, CopyI, EyeI, EyeOffI, IdI, KeyI, LinkI, Lock, NoteI, PasskeyI, RefreshI, SearchI,
  SettingsI, ShieldI, SshI, StarI, TeamI, TrashI, TwoFaI, UserI, WalletI,
} from "@/components/icons"
import { analyze, checkLeaks } from "@/lib/health"
import { Brand } from "@/App"
import { BankSnapshot } from "@/snapshots"

type Tab = "all" | "fav" | "login" | "totp" | "passkey" | "card" | "upi" | "bank" | "id" | "note" | "identity" | "ssh" | "security" | "trash"

const TABS: { id: Tab; label: string; icon: (p: { size?: number; className?: string }) => React.ReactNode; test: (i: Item) => boolean }[] = [
  { id: "all", label: "Everything", icon: AllI, test: () => true },
  { id: "fav", label: "Favourites", icon: StarI, test: (i) => !!i.favorite },
  { id: "login", label: "Logins", icon: KeyI, test: (i) => kindOf(i) === "LOGIN" },
  { id: "totp", label: "2FA codes", icon: TwoFaI, test: (i) => !!i.totp?.trim() },
  { id: "passkey", label: "Passkeys", icon: PasskeyI, test: (i) => (i.passkeys?.length ?? 0) > 0 },
  { id: "card", label: "Cards", icon: CardI, test: (i) => kindOf(i) === "CARD" },
  { id: "upi", label: "UPI", icon: WalletI, test: (i) => kindOf(i) === "UPI" },
  { id: "bank", label: "Banks", icon: BankI, test: (i) => kindOf(i) === "BANK" },
  { id: "id", label: "IDs", icon: IdI, test: (i) => kindOf(i) === "ID" },
  { id: "note", label: "Notes", icon: NoteI, test: (i) => kindOf(i) === "NOTE" },
  { id: "identity", label: "Identities", icon: UserI, test: (i) => kindOf(i) === "IDENTITY" },
  { id: "ssh", label: "SSH keys", icon: SshI, test: (i) => kindOf(i) === "SSH" },
]

const KIND_ICON: Record<Kind, (p: { size?: number; className?: string }) => React.ReactNode> = {
  LOGIN: KeyI, NOTE: NoteI, CARD: CardI, IDENTITY: UserI, SSH: SshI, UPI: WalletI, BANK: BankI, ID: IdI,
}

function copy(text: string, what = "Copied", sensitive = true) {
  void navigator.clipboard.writeText(text).then(() => {
    toast.success(sensitive ? `${what} · clears in 60 s` : what)
    if (sensitive)
      setTimeout(() => {
        // only clear what we put there
        void navigator.clipboard.readText().then((t) => { if (t === text) void navigator.clipboard.writeText("") }).catch(() => undefined)
      }, 60_000)
  })
}

function Favicon({ item, size = 32 }: { item: Item; size?: number }) {
  const host = (item.uris ?? []).filter((u) => !isApp(u)).map(hostOf).find(Boolean)
  const [bad, setBad] = React.useState(false)
  const Icon = KIND_ICON[kindOf(item)]
  if (host && !bad)
    return (
      <img
        src={`https://icons.duckduckgo.com/ip3/${host}.ico`}
        alt=""
        width={size}
        height={size}
        className="shrink-0 rounded-md bg-muted object-contain p-1"
        style={{ width: size, height: size }}
        onError={() => setBad(true)}
        referrerPolicy="no-referrer"
      />
    )
  return (
    <span className="grid shrink-0 place-items-center rounded-md bg-muted text-muted-foreground" style={{ width: size, height: size }}>
      <Icon size={size * 0.55} />
    </span>
  )
}

function useNow(ms = 1000) {
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(t)
  }, [ms])
  return now
}

function TotpCode({ raw, big = false }: { raw: string; big?: boolean }) {
  const t = React.useMemo(() => parseTotp(raw), [raw])
  const now = useNow()
  const [code, setCode] = React.useState("")
  const win = t ? Math.floor(now / 1000 / t.period) : 0
  React.useEffect(() => {
    if (t) void totpCode(t).then(setCode)
  }, [t, win])
  if (!t) return <span className="text-sm text-destructive">Not a valid 2FA secret</span>
  const left = remaining(t, now)
  const shown = code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        copy(code, "Code copied", false)
      }}
      className="group inline-flex items-center gap-2 font-mono tabular-nums"
      title="Copy"
    >
      <span className={cn(big ? "text-2xl font-semibold tracking-wider" : "text-base font-medium", left <= 5 && "text-destructive")}>{shown}</span>
      <span className="relative grid size-5 place-items-center">
        <svg viewBox="0 0 20 20" className="absolute inset-0 -rotate-90">
          <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeOpacity="0.15" strokeWidth="2.5" />
          <circle
            cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="2.5"
            strokeDasharray={`${(left / t.period) * 50.3} 50.3`}
            className={left <= 5 ? "text-destructive" : "text-primary"}
          />
        </svg>
        <span className="text-[9px] font-medium">{left}</span>
      </span>
    </button>
  )
}

function Row({ label, value, secret = false, mono = false, href, multiline = false }: { label: string; value: string; secret?: boolean; mono?: boolean; href?: string; multiline?: boolean }) {
  const [show, setShow] = React.useState(!secret)
  if (!value) return null
  return (
    <div className="group flex items-start gap-3 border-b py-3 last:border-0">
      <div className="min-w-0 flex-1">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className={cn("mt-0.5 break-words text-sm", mono && "font-mono", multiline && "whitespace-pre-wrap")}>
          {show ? (
            href ? (
              <a href={href} target="_blank" rel="noreferrer noopener" className="text-primary hover:underline">
                {value}
              </a>
            ) : (
              value
            )
          ) : (
            "•".repeat(Math.min(Math.max(value.length, 8), 16))
          )}
        </div>
      </div>
      <div className="flex shrink-0 gap-1 opacity-60 group-hover:opacity-100">
        {secret && (
          <Button variant="ghost" size="icon-sm" onClick={() => setShow((s) => !s)} title={show ? "Hide" : "Show"}>
            {show ? <EyeOffI size={16} /> : <EyeI size={16} />}
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" onClick={() => copy(value, `${label} copied`, secret)} title="Copy">
          <CopyI size={16} />
        </Button>
      </div>
    </div>
  )
}

function Section({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border bg-card px-4">
      {title && <h3 className="pt-3 text-xs font-medium tracking-wide text-muted-foreground">{title}</h3>}
      {children}
    </section>
  )
}

function groupDigits(s: string, n = 4) {
  return s.replace(/\D/g, "").replace(new RegExp(`(.{${n}})(?=.)`, "g"), "$1 ")
}

function CardFace({ item }: { item: Item }) {
  const [show, setShow] = React.useState(false)
  const num = wf(item, "number") || item.card?.number || ""
  return (
    <div className="relative aspect-[1.586] w-full max-w-sm overflow-hidden rounded-2xl bg-gradient-to-br from-zinc-800 to-zinc-950 p-5 text-white shadow-lg">
      <div className="flex items-start justify-between">
        <span className="text-sm font-medium opacity-80">{wf(item, "bank") || item.title}</span>
        <span className="text-xs opacity-60">{wf(item, "kind")}</span>
      </div>
      <button type="button" className="absolute inset-x-5 top-1/2 -translate-y-1/2 text-left font-mono text-lg tracking-widest" onClick={() => setShow((s) => !s)}>
        {show ? groupDigits(num) : `•••• •••• •••• ${num.replace(/\D/g, "").slice(-4)}`}
      </button>
      <div className="absolute inset-x-5 bottom-4 flex items-end justify-between text-xs">
        <span className="uppercase opacity-80">{wf(item, "holder")}</span>
        <span className="opacity-80">{wf(item, "expiry")}</span>
      </div>
    </div>
  )
}

function IdPhoto({ item }: { item: Item }) {
  const p = wf(item, "photo")
  if (!p) return null
  const src = p.startsWith("data:") ? p : `data:image/${p.startsWith("/9j") ? "jpeg" : "png"};base64,${p}`
  return <img src={src} alt="" className="h-36 w-28 rounded-lg border object-cover" />
}

function Reprompt({ verify, onOk }: { verify: (pw: string) => Promise<boolean>; onOk: () => void }) {
  const [pw, setPw] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [bad, setBad] = React.useState(false)
  return (
    <form
      className="space-y-3 py-4 text-sm"
      onSubmit={async (e) => {
        e.preventDefault()
        setBusy(true)
        const ok = await verify(pw)
        setBusy(false)
        if (ok) onOk()
        else setBad(true)
      }}
    >
      <p>This item asks for the master password again.</p>
      <div className="flex gap-2">
        <Input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Master password" className="max-w-xs" />
        <Button type="submit" disabled={!pw || busy}>
          Show
        </Button>
      </div>
      {bad && <p className="text-destructive">That's not the master password</p>}
    </form>
  )
}

function Detail({ item, onBack, verify, onEdit }: { item: Item; onBack: () => void; verify: (pw: string) => Promise<boolean>; onEdit: () => void }) {
  const kind = kindOf(item)
  const [unlocked, setUnlocked] = React.useState(!item.reprompt)
  const fields = Object.entries(item.wallet?.fields ?? {}).filter(([k, v]) => v && shownWalletField(k) && k !== "note")
  const provider = wf(item, "provider")
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon-sm" className="md:hidden" onClick={onBack}>
          <BackI />
        </Button>
        <Favicon item={item} size={40} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-heading text-xl font-semibold">{item.title || "Untitled"}</h2>
          <p className="truncate text-sm text-muted-foreground">{subtitle(item)}</p>
        </div>
        {item.deletedAt ? (
          <div className="flex shrink-0 gap-1">
            <Button variant="outline" size="sm" onClick={() => void engine.restore(item.id).then(() => toast.success("Restored"))}>
              Restore
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive"
              onClick={() => confirm("Delete for good, everywhere it syncs?") && void engine.purge(item.id).then(onBack)}
            >
              Delete forever
            </Button>
          </div>
        ) : (
          <div className="flex shrink-0 gap-1">
            <Button variant="outline" size="sm" onClick={onEdit}>
              Edit
            </Button>
            <Button variant="ghost" size="icon-sm" title="Move to trash" onClick={() => void engine.trash(item.id).then(() => (toast.success("Moved to trash"), onBack()))}>
              <TrashI size={16} />
            </Button>
          </div>
        )}
      </div>

      {!unlocked ? (
        <Section>
          <Reprompt verify={verify} onOk={() => setUnlocked(true)} />
        </Section>
      ) : (
        <>
          {kind === "CARD" && <CardFace item={item} />}
          {kind === "ID" && <IdPhoto item={item} />}

          {(item.username || item.password || item.totp) && (
            <Section>
              <Row label="Username" value={item.username ?? ""} />
              <Row label="Password" value={item.password ?? ""} secret mono />
              {item.totp?.trim() && (
                <div className="border-b py-3 last:border-0">
                  <div className="text-xs text-muted-foreground">Verification code</div>
                  <div className="mt-1">
                    <TotpCode raw={item.totp} big />
                  </div>
                </div>
              )}
            </Section>
          )}

          {(item.uris?.length ?? 0) > 0 && (
            <Section title="Websites and apps">
              {item.uris!.map((u, i) => (
                <Row key={i} label={isApp(u) ? "Android app" : "Website"} value={isApp(u) ? u.slice(13) : u} href={isApp(u) ? undefined : /^https?:/.test(u) ? u : `https://${u}`} />
              ))}
            </Section>
          )}

          {fields.length > 0 && (
            <Section>
              {fields.map(([k, v]) => (
                <Row key={k} label={LABELS[k] ?? k} value={v} secret={SENSITIVE.has(k)} mono={SENSITIVE.has(k)} multiline={k === "address" || k === "localAddress"} />
              ))}
            </Section>
          )}

          {item.card && Object.keys(item.card).length > 0 && !item.wallet && (
            <Section>
              {Object.entries(item.card).map(([k, v]) => (
                <Row key={k} label={k} value={v} secret={k === "number" || k === "code"} />
              ))}
            </Section>
          )}

          {provider && <BankSnapshot item={item} provider={provider} />}

          {kind === "ID" && wf(item, "docType").toLowerCase() === "aadhaar" && (
            <p className="text-xs text-muted-foreground">Aadhaar biometric lock and UIDAI services are on your phone only.</p>
          )}

          {(item.passkeys?.length ?? 0) > 0 && (
            <Section title="Passkeys">
              {item.passkeys!.map((p) => (
                <div key={p.credentialId} className="flex items-center gap-3 border-b py-3 last:border-0">
                  <PasskeyI className="text-primary" />
                  <div className="min-w-0 text-sm">
                    <div className="truncate">{p.userName || p.userDisplayName || "Passkey"}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {p.userDisplayName && p.userDisplayName !== p.userName ? `${p.userDisplayName} · ` : ""}
                      {p.rpId}
                      {p.lastUsed ? ` · used ${new Date(p.lastUsed).toLocaleDateString()}` : ""}
                    </div>
                  </div>
                </div>
              ))}
              <p className="pb-3 text-xs text-muted-foreground">Passkeys sign in from SexyWallet on your phone and from the <a href="/extension" className="underline hover:text-foreground">devh Pass browser extension</a>.</p>
            </Section>
          )}

          {(item.fields?.length ?? 0) > 0 && (
            <Section title="Fields">
              {item.fields!.map((f, i) => (
                <Row key={i} label={f.name} value={f.value} secret={!!f.hidden} />
              ))}
            </Section>
          )}

          {(item.notes || wf(item, "note")) && (
            <Section title="Notes">
              <p className="whitespace-pre-wrap py-3 text-sm">{item.notes || wf(item, "note")}</p>
            </Section>
          )}
        </>
      )}

      <p className="text-xs text-muted-foreground">
        {item.folder ? `${item.folder} · ` : ""}
        Updated {item.updated ? new Date(item.updated).toLocaleString() : "—"}
      </p>
    </div>
  )
}

function match(i: Item, q: string) {
  if (!q) return true
  const hay = [i.title, i.username, ...(i.uris ?? []).map(hostOf), i.folder, subtitle(i), ...Object.entries(i.wallet?.fields ?? {}).filter(([k, v]) => !SENSITIVE.has(k) && v.length < 200).map(([, v]) => v)]
    .join(" ")
    .toLowerCase()
  return q
    .toLowerCase()
    .split(/\s+/)
    .every((w) => hay.includes(w))
}

export function VaultView({
  me,
  status,
  vault,
  onLock,
  onSettings,
  onReload,
  onShared,
}: {
  me: Me | null
  status: Status
  vault: Opened
  onLock: () => void
  onSettings: () => void
  onReload: () => Promise<void>
  onShared?: () => void
}) {
  const [tab, setTab] = React.useState<Tab>("all")
  const [q, setQ] = React.useState("")
  const [sel, setSel] = React.useState<string | null>(null)
  const [editing, setEditing] = React.useState<Item | null>(null)
  const search = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if ((e.key === "/" || (e.key === "k" && (e.metaKey || e.ctrlKey))) && document.activeElement?.tagName !== "INPUT") {
        e.preventDefault()
        search.current?.focus()
      }
    }
    addEventListener("keydown", f)
    return () => removeEventListener("keydown", f)
  }, [])

  // Security check: weak and reused passwords (found here), leaked ones (on request).
  const health = React.useMemo(() => analyze(vault.items), [vault.items])
  const [leaks, setLeaks] = React.useState<Map<string, number> | null>(null)
  const [checking, setChecking] = React.useState<string | null>(null)
  const issue = React.useCallback((i: Item) => health.weak.has(i.id) || health.reused.has(i.id) || !!leaks?.has(i.id), [health, leaks])
  const issues = vault.items.filter(issue).length
  const runLeakCheck = async () => {
    setChecking("Starting…")
    try {
      const l = await checkLeaks(vault.items, (d, n) => setChecking(`Checked ${d} of ${n}`))
      setLeaks(l)
      if (l.size) toast.error(`${l.size} ${l.size === 1 ? "password was" : "passwords were"} found in data breaches. Change ${l.size === 1 ? "it" : "them"}.`)
      else toast.success("None of your passwords are in known data breaches")
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setChecking(null)
    }
  }
  const SECURITY = { id: "security" as Tab, label: "Security check", icon: ShieldI, test: issue }

  const source = tab === "trash" ? vault.trash : vault.items
  const t = tab === "security" ? SECURITY : TABS.find((x) => x.id === tab)
  const list = React.useMemo(
    () =>
      source
        .filter((i) => (tab === "trash" ? true : t!.test(i)) && match(i, q))
        .sort((a, b) =>
          tab === "security"
            ? Number(!!leaks?.has(b.id)) - Number(!!leaks?.has(a.id)) || (a.title ?? "").localeCompare(b.title ?? "", undefined, { sensitivity: "base" })
            : (a.title ?? "").localeCompare(b.title ?? "", undefined, { sensitivity: "base" })
        ),
    [source, tab, t, q, leaks]
  )
  const selected = [...vault.items, ...vault.trash].find((i) => i.id === sel) ?? null

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex items-center gap-3 border-b px-4 py-2.5">
        <Brand className="shrink-0 [&>span:last-child]:hidden sm:[&>span:last-child]:inline" />
        <div className="relative ml-auto w-full max-w-md md:ml-6">
          <SearchI size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground" />
          <Input ref={search} value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${vault.items.length} items`} className="h-9 pl-9" />
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Button size="sm" onClick={() => setEditing(blank())}>
            New
          </Button>
          {onShared && (
            <Button variant="ghost" size="sm" title="Shared with my team" onClick={onShared}>
              <TeamI size={16} /> <span className="hidden sm:inline">Shared</span>
            </Button>
          )}
          {me && (
            <Button variant="ghost" size="icon-sm" title="Sync now" onClick={() => void onReload()}>
              <RefreshI size={17} className={cn(status.syncing && "animate-spin")} />
            </Button>
          )}
          <Button variant="ghost" size="icon-sm" title={me?.emails[0] ?? "Settings"} onClick={onSettings}>
            <SettingsI size={17} />
          </Button>
          <Button variant="outline" size="sm" onClick={onLock}>
            <Lock size={15} /> Lock
          </Button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav className="hidden w-52 shrink-0 space-y-0.5 overflow-y-auto border-r p-2 lg:block">
          {[...TABS, ...(health.total ? [SECURITY] : []), { id: "trash" as Tab, label: "Trash", icon: TrashI, test: () => true }].map((x) => {
            const n = x.id === "trash" ? vault.trash.length : x.id === "security" ? issues : vault.items.filter(x.test).length
            if (!n && x.id !== "all" && x.id !== "security") return null
            const Icon = x.icon
            return (
              <button
                key={x.id}
                onClick={() => {
                  setTab(x.id)
                  setSel(null)
                }}
                className={cn("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm hover:bg-muted", tab === x.id && "bg-muted font-medium")}
              >
                <Icon size={17} className={tab === x.id ? "text-primary" : "text-muted-foreground"} />
                <span className="flex-1 text-left">{x.label}</span>
                <span className="text-xs text-muted-foreground tabular-nums">{n}</span>
              </button>
            )
          })}
        </nav>
        <div className={cn("flex min-w-0 flex-1 flex-col md:max-w-sm md:border-r", sel && "hidden md:flex")}>
          <div className="flex gap-1 overflow-x-auto border-b px-2 py-2 lg:hidden">
            {[...TABS.filter((x) => x.id === "all" || vault.items.some(x.test)), ...(health.total ? [SECURITY] : [])].map((x) => (
              <button key={x.id} onClick={() => setTab(x.id)} className={cn("shrink-0 rounded-full px-3 py-1 text-xs", tab === x.id ? "bg-primary text-primary-foreground" : "bg-muted")}>
                {x.label}
              </button>
            ))}
          </div>
          <ul className="flex-1 overflow-y-auto">
            {tab === "security" ? (
              <li className="space-y-3 border-b p-4">
                <div className="flex items-center gap-3">
                  <ShieldI size={28} className={issues ? "text-amber-500" : "text-emerald-600"} />
                  <div>
                    <div className="font-heading font-semibold">{issues ? `${issues} ${issues === 1 ? "login needs" : "logins need"} attention` : "Your passwords look good"}</div>
                    <div className="text-xs text-muted-foreground">
                      {health.weak.size} weak · {new Set([...health.reused.keys()]).size} reused{leaks ? ` · ${leaks.size} leaked` : ""} · {health.total} checked
                    </div>
                  </div>
                </div>
                <Button size="sm" variant="outline" className="w-full" disabled={!!checking} onClick={() => void runLeakCheck()}>
                  {checking ?? (leaks ? "Check for leaked passwords again" : "Check for leaked passwords")}
                </Button>
                <p className="text-[11px] leading-snug text-muted-foreground">
                  Checked against Have I Been Pwned. Only the first 5 characters of each password's SHA-1 hash leave this device; your passwords never do.
                </p>
              </li>
            ) : null}
            {list.map((i) => (
              <li key={i.id}>
                <button onClick={() => setSel(i.id)} className={cn("flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-muted/60", sel === i.id && "bg-muted")}>
                  <Favicon item={i} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 truncate text-sm font-medium">
                      {i.title || "Untitled"}
                      {i.favorite && <StarI size={12} className="text-amber-500" />}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">{subtitle(i)}</div>
                  </div>
                  {tab === "totp" && i.totp && <TotpCode raw={i.totp} />}
                  {tab === "security" && (
                    <span className="flex shrink-0 flex-col items-end gap-0.5">
                      {leaks?.has(i.id) && <span className="rounded bg-destructive/12 px-1.5 py-px text-[10px] font-medium text-destructive">Leaked</span>}
                      {health.weak.has(i.id) && <span className="rounded bg-amber-500/15 px-1.5 py-px text-[10px] font-medium text-amber-700 dark:text-amber-400">Weak</span>}
                      {health.reused.has(i.id) && (
                        <span className="rounded bg-muted px-1.5 py-px text-[10px] font-medium text-muted-foreground">Reused ×{health.reused.get(i.id)}</span>
                      )}
                    </span>
                  )}
                </button>
              </li>
            ))}
            {!list.length && tab !== "security" && <li className="p-8 text-center text-sm text-muted-foreground">{q ? "Nothing matches" : "Nothing here"}</li>}
          </ul>
        </div>
        <main className={cn("min-w-0 flex-1 overflow-y-auto p-4 md:p-6", !sel && !editing && "hidden md:block")}>
          {editing ? (
            <div className="mx-auto max-w-2xl">
              <Editor
                key={editing.id}
                item={editing}
                folders={[...new Set([...(vault.meta.folders ?? []), ...vault.items.map((i) => i.folder ?? "").filter(Boolean)])]}
                onDone={(saved) => {
                  setEditing(null)
                  if (saved) setSel(saved.id)
                }}
              />
            </div>
          ) : selected ? (
            <div className="mx-auto max-w-2xl">
              <Detail key={selected.id} item={selected} onBack={() => setSel(null)} verify={vault.verify} onEdit={() => setEditing(selected)} />
            </div>
          ) : (
            <div className="grid h-full place-items-center text-center text-sm text-muted-foreground">
              <div className="space-y-2">
                <LinkI className="mx-auto" size={28} />
                <p>
                  {vault.items.length} items ·{" "}
                  {me ? (status.error ? status.error : status.lastSync ? `synced ${new Date(status.lastSync).toLocaleTimeString()}` : "syncing") : "kept in this browser only"}
                </p>
                <p className="text-xs">Press / to search</p>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  )
}

const blank = (): Item => ({ id: crypto.randomUUID(), kind: "LOGIN", title: "", username: "", password: "", uris: [] }) as Item

/** Adds or changes an item. Wallet entries (cards, UPI, banks, IDs from SexyWallet) keep their details; those are edited on the phone. */
function Editor({ item: start, folders, onDone }: { item: Item; folders: string[]; onDone: (saved: Item | null) => void }) {
  const isNew = !engine.items.has(start.id)
  const [it, setIt] = React.useState<Item>(start)
  const [show, setShow] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const set = (p: Partial<Item>) => setIt((x) => ({ ...x, ...p }))
  const kind = kindOf(it)
  const wallet = !!it.wallet
  const card = (it.card ?? {}) as Record<string, string>
  const setCard = (k: string, v: string) => set({ card: { ...card, [k]: v } })
  const fields = it.fields ?? []
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const clean: Item = {
        ...it,
        title: it.title?.trim() || (it.uris?.[0] ? hostOf(it.uris[0]) : "Untitled"),
        uris: (it.uris ?? []).map((u) => u.trim()).filter(Boolean),
        fields: fields.filter((f) => f.name.trim() || f.value),
      }
      const saved = (await engine.save(clean as unknown as CoreItem)) as unknown as Item
      toast.success(isNew ? "Added" : "Saved")
      onDone(saved)
    } catch (x) {
      toast.error(x instanceof Error ? x.message : String(x))
      setBusy(false)
    }
  }
  return (
    <form onSubmit={save} className="space-y-4">
      <div className="flex items-center gap-2">
        <h2 className="flex-1 font-heading text-xl font-semibold">{isNew ? "New item" : "Edit"}</h2>
        <Button type="button" variant="ghost" onClick={() => onDone(null)}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          Save
        </Button>
      </div>
      {isNew && (
        <div className="flex flex-wrap gap-1">
          {(["LOGIN", "NOTE", "CARD", "IDENTITY"] as Kind[]).map((k) => (
            <button
              type="button"
              key={k}
              onClick={() => set({ kind: k })}
              className={cn("rounded-full px-3 py-1 text-sm", kind === k ? "bg-primary text-primary-foreground" : "bg-muted")}
            >
              {{ LOGIN: "Login", NOTE: "Note", CARD: "Card", IDENTITY: "Identity" }[k as "LOGIN"]}
            </button>
          ))}
        </div>
      )}
      <Section>
        <EField label="Name">
          <Input autoFocus={isNew} value={it.title ?? ""} onChange={(e) => set({ title: e.target.value })} />
        </EField>
        {(kind === "LOGIN" || kind === "IDENTITY") && !wallet && (
          <EField label={kind === "IDENTITY" ? "Username" : "Username or email"}>
            <Input value={it.username ?? ""} onChange={(e) => set({ username: e.target.value })} autoComplete="off" />
          </EField>
        )}
        {kind === "LOGIN" && !wallet && (
          <>
            <EField label="Password">
              <div className="flex gap-1">
                <Input type={show ? "text" : "password"} className="font-mono" value={it.password ?? ""} onChange={(e) => set({ password: e.target.value })} autoComplete="new-password" />
                <Button type="button" variant="ghost" size="icon" title={show ? "Hide" : "Show"} onClick={() => setShow(!show)}>
                  {show ? <EyeOffI size={16} /> : <EyeI size={16} />}
                </Button>
                <Button type="button" variant="outline" onClick={() => (set({ password: generate(DEFAULT_GEN) }), setShow(true))}>
                  Generate
                </Button>
              </div>
            </EField>
            <EField label="2FA secret or otpauth:// link">
              <Input className="font-mono" value={it.totp ?? ""} onChange={(e) => set({ totp: e.target.value })} autoComplete="off" />
            </EField>
            <EField label="Websites (one per line)">
              <Textarea rows={2} value={(it.uris ?? []).join("\n")} onChange={(e) => set({ uris: e.target.value.split("\n") })} placeholder="https://example.com" />
            </EField>
          </>
        )}
        {kind === "CARD" && !wallet && (
          <div className="grid grid-cols-2 gap-3 py-3">
            {(
              [
                ["holder", "Name on card"],
                ["number", "Number"],
                ["expMonth", "Expiry month"],
                ["expYear", "Expiry year"],
                ["code", "CVV"],
                ["brand", "Brand"],
              ] as const
            ).map(([k, l]) => (
              <EField key={k} label={l} bare>
                <Input value={card[k] ?? ""} onChange={(e) => setCard(k, e.target.value)} autoComplete="off" />
              </EField>
            ))}
          </div>
        )}
        {wallet && <p className="py-3 text-sm text-muted-foreground">The card, UPI, bank or ID details are edited in SexyWallet on your phone.</p>}
      </Section>
      <Section title="Fields">
        {fields.map((f, i) => (
          <div key={i} className="flex gap-2 py-2">
            <Input placeholder="Name" value={f.name} onChange={(e) => set({ fields: fields.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} className="w-40" />
            <Input
              placeholder="Value"
              type={f.hidden ? "password" : "text"}
              value={f.value}
              onChange={(e) => set({ fields: fields.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })}
            />
            <Button type="button" variant="ghost" size="icon" title={f.hidden ? "Hidden" : "Shown"} onClick={() => set({ fields: fields.map((x, j) => (j === i ? { ...x, hidden: !x.hidden } : x)) })}>
              {f.hidden ? <EyeOffI size={16} /> : <EyeI size={16} />}
            </Button>
            <Button type="button" variant="ghost" size="icon" title="Remove" onClick={() => set({ fields: fields.filter((_, j) => j !== i) })}>
              <TrashI size={16} />
            </Button>
          </div>
        ))}
        <Button type="button" variant="ghost" size="sm" className="my-2" onClick={() => set({ fields: [...fields, { name: "", value: "" }] })}>
          Add a field
        </Button>
      </Section>
      <Section>
        <EField label="Notes">
          <Textarea rows={4} value={it.notes ?? ""} onChange={(e) => set({ notes: e.target.value })} />
        </EField>
        <EField label="Folder">
          <Input list="folders" value={it.folder ?? ""} onChange={(e) => set({ folder: e.target.value })} />
          <datalist id="folders">
            {folders.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
        </EField>
        <label className="flex items-center gap-2 py-3 text-sm">
          <input type="checkbox" checked={!!it.favorite} onChange={(e) => set({ favorite: e.target.checked })} /> Favourite
        </label>
        <label className="flex items-center gap-2 pb-3 text-sm">
          <input type="checkbox" checked={!!it.reprompt} onChange={(e) => set({ reprompt: e.target.checked })} /> Ask for the master password before showing it
        </label>
      </Section>
    </form>
  )
}

function EField({ label, children, bare }: { label: string; children: React.ReactNode; bare?: boolean }) {
  return (
    <label className={cn("block space-y-1.5", !bare && "border-b py-3 last:border-0")}>
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}
