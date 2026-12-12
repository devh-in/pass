import * as React from "react"
import { toast } from "sonner"

import { api, ApiError, type Me } from "@/lib/api"
import { engine } from "@/lib/engine"
import type { Status } from "@core/msg"
import type { Opened } from "@/lib/vault"
import type { Item } from "@/lib/model"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Toaster } from "@/components/ui/sonner"
import { Lock } from "@/components/icons"
import { VaultView } from "@/vault-view"
import { SettingsView } from "@/settings-view"
import { LocalSettings } from "@/vault-tools"
import { SharedView } from "@/shared-view"

/** The vault locks itself after this long without a click or key. */
const IDLE_MS = 15 * 60_000

const ERRORS: Record<string, string> = {
  app_disabled: "Your workspace has turned Pass off for your account. Ask your admin.",
  cancelled: "Sign-in was cancelled.",
  verify: "Verification couldn't confirm that address. Try again.",
  expired: "That sign-in took too long. Try again.",
}

/** devh users pick Pass's colour on profile.devh.in; everyone else gets the default. */
async function applyAccent(email: string) {
  try {
    const r = await fetch(`https://profile.devh.in/api/public?email=${encodeURIComponent(email)}`)
    if (!r.ok) return
    const c = (await r.json())?.accents?.pass
    if (typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c)) {
      document.documentElement.style.setProperty("--primary", c)
      document.querySelector('meta[name="theme-color"]')?.setAttribute("content", c)
    }
  } catch {
    /* default colour */
  }
}

export function Brand({ className = "" }: { className?: string }) {
  return (
    <div className={`flex items-center gap-2 font-heading font-semibold tracking-tight ${className}`}>
      <span className="grid size-7 place-items-center rounded-lg bg-primary text-primary-foreground">
        <Lock size={16} strokeWidth={2.2} />
      </span>
      <span>
        devh <span className="text-primary">Pass</span>
      </span>
    </div>
  )
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="grid min-h-dvh place-items-center p-6">{children}</div>
}

function SignIn({ onLocal }: { onLocal: () => void }) {
  const err = new URLSearchParams(location.search).get("error")
  return (
    <Centered>
      <div className="w-full max-w-sm space-y-6">
        <Brand className="text-xl" />
        <div className="space-y-2">
          <h1 className="font-heading text-2xl font-semibold">Your vault, on every device</h1>
          <p className="text-sm text-muted-foreground">
            Passwords, 2FA codes, passkeys, cards, UPI, banks and IDs, synced end to end with SexyWallet and the browser extension. Only your master
            password opens them; this site never sees it.
          </p>
        </div>
        {err && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{ERRORS[err] ?? "Sign-in failed."}</p>}
        <Button className="h-11 w-full" onClick={() => location.assign(`/auth/login?next=${encodeURIComponent(location.pathname)}`)}>
          Sign in with your email
        </Button>
        <p className="text-xs text-muted-foreground">
          Sign-in is by devh Verify: a provider (Google, GitHub…) or a link sent to your address. Any address works; add
          more to the same account later.
        </p>
        <button type="button" className="w-full text-center text-sm text-muted-foreground hover:text-foreground hover:underline" onClick={onLocal}>
          Use without an account (this browser only)
        </button>
        <a href="/extension" className="block text-center text-sm text-muted-foreground hover:text-foreground hover:underline">
          Get the browser extension
        </a>
      </div>
    </Centered>
  )
}

function CreateVault({ signedIn, onBack }: { signedIn: boolean; onBack?: () => void }) {
  const [a, setA] = React.useState("")
  const [b, setB] = React.useState("")
  const [err, setErr] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (a.length < 8) return setErr("Use at least 8 characters")
    if (a !== b) return setErr("The two don't match")
    setBusy(true)
    try {
      await engine.create(a)
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x))
      setBusy(false)
    }
  }
  return (
    <Centered>
      <form onSubmit={submit} className="w-full max-w-sm space-y-5">
        <Brand className="text-xl" />
        <div className="space-y-2">
          <h1 className="font-heading text-2xl font-semibold">Make your vault</h1>
          <p className="text-sm text-muted-foreground">
            {signedIn
              ? "This account has no vault yet. Pick a master password: it opens your vault everywhere and is never sent anywhere, so it can't be reset. Using SexyWallet already? Turn on sync there instead and its vault shows up here."
              : "Pick a master password. The vault stays in this browser; sign in any time to sync it with your phone and other browsers. The password can't be reset: keep it safe."}
          </p>
        </div>
        <Input type="password" autoFocus autoComplete="new-password" placeholder="Master password" value={a} onChange={(e) => (setA(e.target.value), setErr(""))} className="h-11" />
        <Input type="password" autoComplete="new-password" placeholder="Again" value={b} onChange={(e) => (setB(e.target.value), setErr(""))} className="h-11" />
        {err && <p className="text-sm text-destructive">{err}</p>}
        <Button type="submit" className="h-11 w-full" disabled={!a || busy}>
          {busy ? <Spinner /> : "Create vault"}
        </Button>
        {onBack && (
          <button type="button" className="w-full text-center text-xs text-muted-foreground hover:underline" onClick={onBack}>
            Back
          </button>
        )}
        {signedIn && (
          <button type="button" className="w-full text-center text-xs text-muted-foreground hover:underline" onClick={() => void signOut()}>
            Sign out
          </button>
        )}
      </form>
    </Centered>
  )
}

async function signOut() {
  await engine.signOut()
  location.assign("/")
}

function Unlock({ status }: { status: Status }) {
  const [pw, setPw] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [err, setErr] = React.useState("")
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!pw || busy) return
    setBusy(true)
    setErr("")
    try {
      await engine.unlock(pw)
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x))
      setBusy(false)
    }
  }
  return (
    <Centered>
      <form onSubmit={submit} className="w-full max-w-sm space-y-6">
        <Brand className="text-xl" />
        <div className="space-y-1">
          <h1 className="font-heading text-2xl font-semibold">Unlock</h1>
          <p className="text-sm text-muted-foreground">
            {status.signedIn ? status.emails[0] : "This browser only"}
            {status.rekeyed ? " · the master password changed on another device" : ""}
          </p>
        </div>
        <Input type="password" autoFocus autoComplete="current-password" placeholder="Master password" value={pw} onChange={(e) => setPw(e.target.value)} className="h-11" />
        {err && <p className="text-sm text-destructive">{err}</p>}
        <Button type="submit" className="h-11 w-full" disabled={!pw || busy}>
          {busy ? <Spinner /> : "Unlock"}
        </Button>
        {status.signedIn ? (
          <button type="button" className="w-full text-center text-xs text-muted-foreground hover:underline" onClick={() => void signOut()}>
            Sign out
          </button>
        ) : (
          <button
            type="button"
            className="w-full text-center text-xs text-muted-foreground hover:underline"
            onClick={() => location.assign(`/auth/login?next=${encodeURIComponent(location.pathname)}`)}
          >
            Sign in to sync this vault
          </button>
        )}
      </form>
    </Centered>
  )
}

/** The account has a vault and this browser has another one with items: keep which? */
function Merge({ theirs, mine }: { theirs: number; mine: number }) {
  const [mode, setMode] = React.useState<"" | "merge" | "browser">("")
  const [pw, setPw] = React.useState("")
  const [err, setErr] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const run = async (m: "merge" | "server" | "browser") => {
    setBusy(true)
    setErr("")
    try {
      await engine.settle(m, pw)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setErr(/password|decrypt|operation/i.test(msg) ? "That's not the account vault's master password" : msg)
    } finally {
      setBusy(false)
    }
  }
  const n = (k: number) => `${k} item${k === 1 ? "" : "s"}`
  return (
    <Centered>
      <div className="w-full max-w-sm space-y-4">
        <Brand className="text-xl" />
        <h1 className="font-heading text-2xl font-semibold">Your account has a vault already</h1>
        <p className="text-sm text-muted-foreground">
          pass.devh.in holds {n(theirs)}; this browser has {n(mine)} of its own. Pick what to keep.
        </p>
        {mode === "merge" ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault()
              void run("merge")
            }}
          >
            <p className="text-sm text-muted-foreground">Type the master password of the account's vault. It becomes this browser's too.</p>
            <Input type="password" autoFocus placeholder="Account vault's master password" value={pw} onChange={(e) => (setPw(e.target.value), setErr(""))} className="h-11" />
            {err && <p className="text-sm text-destructive">{err}</p>}
            <Button type="submit" className="h-11 w-full" disabled={!pw || busy}>
              {busy ? <Spinner /> : "Merge"}
            </Button>
            <button type="button" className="w-full text-center text-xs text-muted-foreground hover:underline" onClick={() => setMode("")}>
              Back
            </button>
          </form>
        ) : mode === "browser" ? (
          <div className="space-y-3">
            <p className="text-sm text-destructive">The {n(theirs)} on pass.devh.in will be deleted, everywhere it syncs, and this browser's vault takes their place.</p>
            {err && <p className="text-sm text-destructive">{err}</p>}
            <Button variant="destructive" className="h-11 w-full" onClick={() => void run("browser")} disabled={busy}>
              {busy ? <Spinner /> : "Delete the account's vault"}
            </Button>
            <button type="button" className="w-full text-center text-xs text-muted-foreground hover:underline" onClick={() => setMode("")}>
              Back
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            <Button className="h-11 w-full" onClick={() => setMode("merge")}>
              Merge both
            </Button>
            <Button variant="outline" className="h-11 w-full" disabled={busy} onClick={() => confirm(`Drop this browser's ${n(mine)} and use the account's vault?`) && void run("server")}>
              Use the account's vault
            </Button>
            <button type="button" className="w-full pt-1 text-center text-xs text-destructive/80 hover:text-destructive" onClick={() => setMode("browser")}>
              Keep only this browser's…
            </button>
            {err && <p className="text-sm text-destructive">{err}</p>}
          </div>
        )}
      </div>
    </Centered>
  )
}

/** The engine's state, re-read whenever it changes. */
function useEngine() {
  const [, bump] = React.useReducer((n: number) => n + 1, 0)
  React.useEffect(() => engine.onChange(bump), [])
  return engine.status()
}

function opened(): Opened {
  const all = [...engine.items.values()] as unknown as Item[]
  return {
    items: all.filter((i) => !i.deletedAt).sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0)),
    trash: all.filter((i) => i.deletedAt),
    meta: engine.meta,
    rev: 0,
    failed: engine.failed,
    verify: (pw) => engine.verify(pw),
  }
}

export default function App() {
  const [me, setMe] = React.useState<Me | null>(null)
  const [state, setState] = React.useState<"loading" | "ready" | "error">("loading")
  const [local, setLocal] = React.useState(false)
  const pageOf = () => (location.pathname.startsWith("/settings") ? "settings" : location.pathname.startsWith("/shared") ? "shared" : "vault") as "vault" | "settings" | "shared"
  const [page, setPage] = React.useState(pageOf)
  const [fail, setFail] = React.useState("")
  const status = useEngine()

  const load = React.useCallback(async () => {
    try {
      await engine.load()
      try {
        const m = await api.me()
        setMe(m)
        if (m.devh) void applyAccent(m.devh)
        await engine.useSession(m.account, m.emails, m.devh ?? null)
        await engine.sync()
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 401)) throw e
        // signed out: whatever vault this browser holds stays usable
        setMe(null)
        if (engine.signedIn) await engine.forget()
      }
      setState("ready")
    } catch (e) {
      setFail(e instanceof Error ? e.message : String(e))
      setState("error")
    }
  }, [])

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load() sets state after its awaits
    void load()
    const linked = new URLSearchParams(location.search).get("linked")
    const msg: Record<string, [boolean, string]> = {
      ok: [true, "Address added"],
      same: [true, "That address is already on this account"],
      moved: [true, "The two accounts are now one"],
      both_vaults: [false, "That address has its own vault. Reset one of them first (Account → Reset vault), then add it again."],
      too_many: [false, "An account can have up to 10 addresses"],
      expired: [false, "That sign-in expired or was started elsewhere. Try adding the address again."],
    }
    if (linked && msg[linked]) {
      const [ok, text] = msg[linked]
      if (ok) toast.success(text)
      else toast.error(text, { duration: 10000 })
    }
    if (linked || new URLSearchParams(location.search).has("error")) history.replaceState(null, "", location.pathname)
  }, [load])

  // keep in step with other devices while open
  React.useEffect(() => {
    if (!me) return
    const t = setInterval(() => void engine.sync(), 60_000)
    const f = () => document.visibilityState === "visible" && void engine.sync()
    document.addEventListener("visibilitychange", f)
    return () => {
      clearInterval(t)
      document.removeEventListener("visibilitychange", f)
    }
  }, [me])

  const go = (p: "vault" | "settings" | "shared") => {
    setPage(p)
    history.pushState(null, "", p === "vault" ? "/" : `/${p}`)
  }
  React.useEffect(() => {
    const f = () => setPage(pageOf())
    addEventListener("popstate", f)
    return () => removeEventListener("popstate", f)
  }, [])

  // Lock after a while without activity, and when the tab has been hidden that long.
  const lastActive = React.useRef(0)
  const unlocked = !status.locked
  React.useEffect(() => {
    if (!unlocked) return
    lastActive.current = Date.now()
    const bump = () => (lastActive.current = Date.now())
    const evs = ["pointerdown", "keydown", "scroll"] as const
    evs.forEach((e) => addEventListener(e, bump, { passive: true }))
    const t = setInterval(() => {
      if (Date.now() - lastActive.current > IDLE_MS) {
        void engine.lock()
        toast("Locked after 15 minutes without activity")
      }
    }, 10_000)
    return () => {
      evs.forEach((e) => removeEventListener(e, bump))
      clearInterval(t)
    }
  }, [unlocked])

  const refresh = async () => {
    const m = await api.me()
    setMe(m)
    return m
  }

  let body: React.ReactNode
  if (state === "loading" || (status.vault === "unknown" && !status.error))
    body = (
      <Centered>
        <Spinner />
      </Centered>
    )
  else if (state === "error" || status.vault === "unknown")
    body = (
      <Centered>
        <div className="space-y-3 text-center">
          <p className="text-sm text-destructive">{fail || status.error}</p>
          <Button variant="outline" onClick={() => location.reload()}>
            Try again
          </Button>
        </div>
      </Centered>
    )
  else if (page === "settings" && me) body = <SettingsView me={me} onBack={() => go("vault")} refresh={refresh} />
  else if (page === "settings" && status.vault === "ready" && !status.locked) body = <LocalSettings onBack={() => go("vault")} />
  else if (status.vault === "none" && !me) body = local ? <CreateVault signedIn={false} onBack={() => setLocal(false)} /> : <SignIn onLocal={() => setLocal(true)} />
  else if (status.vault === "none") body = <CreateVault signedIn />
  else if (status.locked) body = <Unlock status={status} />
  else if (status.merge) body = <Merge theirs={status.merge.theirs} mine={status.count} />
  else if (page === "shared" && me) body = <SharedView me={me} onBack={() => go("vault")} />
  else
    body = (
      <VaultView
        me={me}
        status={status}
        vault={opened()}
        onLock={() => void engine.lock()}
        onSettings={() => go("settings")}
        onShared={me ? () => go("shared") : undefined}
        onReload={() => engine.sync()}
      />
    )

  return (
    <>
      {body}
      <Toaster position="bottom-center" />
    </>
  )
}
