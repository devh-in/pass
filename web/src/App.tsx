import * as React from "react"
import { toast } from "sonner"

import { api, ApiError, type Me } from "@/lib/api"
import { WrongPassword } from "@/lib/crypto"
import { openVault, type Opened } from "@/lib/vault"
import { decodeVault, type Header, type WireRecord } from "@/lib/wire"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Toaster } from "@/components/ui/sonner"
import { Lock, PhoneI } from "@/components/icons"
import { VaultView } from "@/vault-view"
import { SettingsView } from "@/settings-view"

/** The vault locks itself after this long without a click or key. */
const IDLE_MS = 15 * 60_000

const ERRORS: Record<string, string> = {
  cancelled: "Sign-in was cancelled.",
  verify: "devh Verify couldn't confirm that address. Try again.",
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

function SignIn() {
  const err = new URLSearchParams(location.search).get("error")
  return (
    <Centered>
      <div className="w-full max-w-sm space-y-6">
        <Brand className="text-xl" />
        <div className="space-y-2">
          <h1 className="font-heading text-2xl font-semibold">Your vault, on every device</h1>
          <p className="text-sm text-muted-foreground">
            Passwords, 2FA codes, passkeys, cards, UPI, banks and IDs from SexyWallet, synced end to end. Only your master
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
      </div>
    </Centered>
  )
}

function Unlock({ me, header, onOpen }: { me: Me; header: Header; onOpen: (password: string) => Promise<void> }) {
  const [pw, setPw] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [err, setErr] = React.useState("")
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!pw || busy) return
    setBusy(true)
    setErr("")
    try {
      await onOpen(pw)
    } catch (x) {
      setErr(x instanceof WrongPassword ? x.message : x instanceof Error ? x.message : String(x))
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
            {me.emails[0]} · {header.rev ? `revision ${header.rev}` : "empty"}
          </p>
        </div>
        <Input
          type="password"
          autoFocus
          autoComplete="current-password"
          placeholder="Master password"
          value={pw}
          onChange={(e) => setPw(e.target.value)}
          className="h-11"
        />
        {err && <p className="text-sm text-destructive">{err}</p>}
        <Button type="submit" className="h-11 w-full" disabled={!pw || busy}>
          {busy ? <Spinner /> : "Unlock"}
        </Button>
        <button type="button" className="w-full text-center text-xs text-muted-foreground hover:underline" onClick={() => void api.logout().then(() => location.reload())}>
          Sign out
        </button>
      </form>
    </Centered>
  )
}

function NoVault({ me, onSettings }: { me: Me; onSettings: () => void }) {
  return (
    <Centered>
      <div className="w-full max-w-md space-y-5">
        <Brand className="text-xl" />
        <div className="flex gap-3 rounded-xl border p-4">
          <PhoneI className="mt-0.5 shrink-0 text-primary" />
          <div className="space-y-1 text-sm">
            <p className="font-medium">Nothing synced yet</p>
            <p className="text-muted-foreground">
              Open SexyWallet on your phone → Vault → Settings → <b>Sync with pass.devh.in</b>, and sign in with{" "}
              {me.emails.length > 1 ? "one of your addresses" : me.emails[0]}. Your vault shows here once it has uploaded.
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => location.reload()}>
            Check again
          </Button>
          <Button variant="ghost" onClick={onSettings}>
            Account
          </Button>
        </div>
      </div>
    </Centered>
  )
}

export default function App() {
  const [me, setMe] = React.useState<Me | null>(null)
  const [state, setState] = React.useState<"loading" | "signedout" | "ready" | "error">("loading")
  const [data, setData] = React.useState<{ header: Header; records: WireRecord[] } | null>(null)
  const [opened, setOpened] = React.useState<Opened | null>(null)
  const [page, setPage] = React.useState<"vault" | "settings">(location.pathname.startsWith("/settings") ? "settings" : "vault")
  const [fail, setFail] = React.useState("")

  const load = React.useCallback(async () => {
    try {
      const m = await api.me()
      setMe(m)
      if (m.devh) void applyAccent(m.devh)
      const buf = await api.vault()
      setData(decodeVault(buf))
      setState("ready")
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setState("signedout")
      else {
        setFail(e instanceof Error ? e.message : String(e))
        setState("error")
      }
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
    }
    if (linked && msg[linked]) {
      const [ok, text] = msg[linked]
      if (ok) toast.success(text)
      else toast.error(text, { duration: 10000 })
    }
    if (linked || new URLSearchParams(location.search).has("error")) history.replaceState(null, "", location.pathname)
  }, [load])

  const go = (p: "vault" | "settings") => {
    setPage(p)
    history.pushState(null, "", p === "settings" ? "/settings" : "/")
  }
  React.useEffect(() => {
    const f = () => setPage(location.pathname.startsWith("/settings") ? "settings" : "vault")
    addEventListener("popstate", f)
    return () => removeEventListener("popstate", f)
  }, [])

  // Lock after a while without activity, and when the tab has been hidden that long.
  const lastActive = React.useRef(0)
  React.useEffect(() => {
    if (!opened) return
    const bump = () => (lastActive.current = Date.now())
    const evs = ["pointerdown", "keydown", "scroll"] as const
    evs.forEach((e) => addEventListener(e, bump, { passive: true }))
    const t = setInterval(() => {
      if (Date.now() - lastActive.current > IDLE_MS) {
        setOpened(null)
        toast("Locked after 15 minutes without activity")
      }
    }, 10_000)
    return () => {
      evs.forEach((e) => removeEventListener(e, bump))
      clearInterval(t)
    }
  }, [opened])

  const refresh = async () => {
    const m = await api.me()
    setMe(m)
    return m
  }

  let body: React.ReactNode
  if (state === "loading")
    body = (
      <Centered>
        <Spinner />
      </Centered>
    )
  else if (state === "signedout") body = <SignIn />
  else if (state === "error")
    body = (
      <Centered>
        <div className="space-y-3 text-center">
          <p className="text-sm text-destructive">{fail}</p>
          <Button variant="outline" onClick={() => location.reload()}>
            Try again
          </Button>
        </div>
      </Centered>
    )
  else if (page === "settings" && me) body = <SettingsView me={me} onBack={() => go("vault")} refresh={refresh} />
  else if (!data?.header.keys && me) body = <NoVault me={me} onSettings={() => go("settings")} />
  else if (!opened && me && data)
    body = (
      <Unlock
        me={me}
        header={data.header}
        onOpen={async (pw) => {
          const o = await openVault(pw, data.header, data.records)
          lastActive.current = Date.now()
          setOpened(o)
          if (o.failed) toast.error(`${o.failed} item${o.failed === 1 ? "" : "s"} couldn't be opened`)
        }}
      />
    )
  else if (opened && me)
    body = (
      <VaultView
        me={me}
        vault={opened}
        onLock={() => setOpened(null)}
        onSettings={() => go("settings")}
        onReload={async () => {
          await load()
          setOpened(null)
        }}
      />
    )

  return (
    <>
      {body}
      <Toaster position="bottom-center" />
    </>
  )
}
