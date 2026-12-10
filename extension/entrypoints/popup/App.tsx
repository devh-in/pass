import * as React from "react"
import { browser } from "wxt/browser"
import { send, PUBLIC } from "@/lib/msg"
import { Brand, Button, Secret, Spinner, UnlockForm, useAppearance } from "@/components/ui"
import { useStatus, useVault } from "@/components/hooks"
import { AllI, KeyI, Lock, RefreshI, SettingsI } from "@/components/icons"
import { cn } from "@/lib/utils"
import { strength } from "@/lib/gen"
import { SiteView, VaultView } from "./vault"
import { GeneratorView } from "./generator"
import { SettingsView } from "./settings"

export default function App() {
  const [status, reload] = useStatus()
  useAppearance(status)
  return (
    <div className="flex h-[580px] w-[380px] flex-col overflow-hidden bg-background text-foreground">
      {!status ? (
        <Center>
          <Spinner />
        </Center>
      ) : !status.signedIn ? (
        <SignIn error={status.error} />
      ) : status.vault === "none" ? (
        <CreateVault onDone={reload} />
      ) : status.vault === "unknown" ? (
        <Loading error={status.error} />
      ) : status.locked ? (
        <Locked status={status} onDone={reload} />
      ) : (
        <Main syncing={status.syncing} error={status.error} />
      )}
    </div>
  )
}

function Center({ children }: { children: React.ReactNode }) {
  return <div className="grid flex-1 place-items-center p-6">{children}</div>
}

function SignIn({ error }: { error: string | null }) {
  return (
    <div className="flex flex-1 flex-col justify-center gap-5 p-7">
      <Brand />
      <div>
        <h1 className="text-xl font-semibold">Your vault, in this browser</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Passwords, 2FA codes, passkeys and cards from your phone and pass.devh.in, filled right where you type. Everything is encrypted on your devices; only your master password opens it.
        </p>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
      <Button onClick={() => void send({ t: "signIn" }).then(() => window.close())}>Sign in with your email</Button>
      <p className="text-xs text-muted-foreground">Sign-in opens in a tab here and closes itself when you're done.</p>
    </div>
  )
}

function Loading({ error }: { error: string | null }) {
  React.useEffect(() => {
    void send({ t: "sync" }).catch(() => {})
  }, [])
  return (
    <Center>
      <div className="flex flex-col items-center gap-3 text-sm text-muted-foreground">
        {error ? <p className="text-destructive">{error}</p> : <Spinner />}
        {error && (
          <Button variant="outline" onClick={() => void send({ t: "sync" })}>
            Try again
          </Button>
        )}
      </div>
    </Center>
  )
}

function CreateVault({ onDone }: { onDone: () => void }) {
  const [a, setA] = React.useState("")
  const [b, setB] = React.useState("")
  const [err, setErr] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const go = async () => {
    if (a.length < 8) return setErr("Use at least 8 characters")
    if (a !== b) return setErr("The two don't match")
    setBusy(true)
    try {
      await send({ t: "create", pw: a })
      onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-1 flex-col justify-center gap-3 p-7">
      <Brand />
      <h1 className="mt-2 text-lg font-semibold">Make your vault</h1>
      <p className="text-sm text-muted-foreground">
        Pick a master password. It opens your vault everywhere and is never sent anywhere, so it can't be reset: keep it safe. Using SexyWallet already? Turn on sync there instead and its vault shows up here.
      </p>
      <Secret value={a} onChange={setA} placeholder="Master password" autoFocus />
      <Secret value={b} onChange={setB} placeholder="Again" onEnter={go} />
      {a && <StrengthBar value={strength(a)} />}
      {err && <p className="text-xs text-destructive">{err}</p>}
      <Button onClick={go} busy={busy}>
        Create vault
      </Button>
      <button className="text-xs text-muted-foreground hover:text-foreground" onClick={() => void send({ t: "signOut" })}>
        Sign out
      </button>
    </div>
  )
}

export function StrengthBar({ value }: { value: number }) {
  const label = ["Very weak", "Weak", "Fair", "Strong", "Very strong"][value]
  return (
    <div className="flex items-center gap-2">
      <div className="flex flex-1 gap-1">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={cn("h-1 flex-1 rounded-full", i < value ? (value <= 1 ? "bg-destructive" : value === 2 ? "bg-amber-500" : "bg-emerald-500") : "bg-muted")} />
        ))}
      </div>
      <span className="w-20 text-right text-[11px] text-muted-foreground">{label}</span>
    </div>
  )
}

function Locked({ status, onDone }: { status: NonNullable<ReturnType<typeof useStatus>[0]>; onDone: () => void }) {
  return (
    <div className="flex flex-1 flex-col justify-center gap-5 p-7">
      <Brand />
      <div>
        <h1 className="text-lg font-semibold">Locked</h1>
        <p className="mt-1 truncate text-sm text-muted-foreground">{status.emails[0]}</p>
      </div>
      <UnlockForm status={status} onDone={onDone} />
      <button className="text-xs text-muted-foreground hover:text-foreground" onClick={() => void send({ t: "signOut" })}>
        Sign out
      </button>
    </div>
  )
}

type Tab = "site" | "vault" | "gen" | "settings"

function Main({ syncing, error }: { syncing: boolean; error: string | null }) {
  const [tab, setTab] = React.useState<Tab>("site")
  const [stamp, setStamp] = React.useState(0)
  const [vault, reload] = useVault(stamp)
  const [url, setUrl] = React.useState("")
  const bump = () => setStamp((n) => n + 1)
  React.useEffect(() => {
    void browser.tabs.query({ active: true, currentWindow: true }).then(([t]) => setUrl(t?.url ?? ""))
  }, [])
  // pick up edits from other devices as syncs land
  const wasSyncing = React.useRef(false)
  React.useEffect(() => {
    if (wasSyncing.current && !syncing) void reload()
    wasSyncing.current = syncing
  }, [syncing, reload])
  React.useEffect(() => {
    const id = setInterval(() => void send({ t: "touch" }).catch(() => {}), 20_000)
    return () => clearInterval(id)
  }, [])

  return (
    <>
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <Brand small />
        <span className="flex-1" />
        <Button variant="ghost" size="icon" title="Sync now" onClick={() => void send({ t: "sync" }).then(bump)}>
          <RefreshI size={16} className={cn(syncing && "animate-spin")} />
        </Button>
        <Button variant="ghost" size="icon" title="Lock" onClick={() => void send({ t: "lock" })}>
          <Lock size={16} />
        </Button>
      </header>
      {error && <p className="border-b bg-destructive/10 px-3 py-1.5 text-xs text-destructive">{error}</p>}
      <main className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        {!vault ? (
          <Center>
            <Spinner />
          </Center>
        ) : tab === "site" ? (
          <SiteView data={vault} url={url} onChange={bump} />
        ) : tab === "vault" ? (
          <VaultView data={vault} url={url} onChange={bump} />
        ) : tab === "gen" ? (
          <GeneratorView />
        ) : (
          <SettingsView />
        )}
      </main>
      <nav className="grid grid-cols-4 border-t">
        {(
          [
            ["site", "This site", <AllI key="a" size={18} />],
            ["vault", "Vault", <Lock key="b" size={18} />],
            ["gen", "Generator", <KeyI key="c" size={18} />],
            ["settings", "Settings", <SettingsI key="d" size={18} />],
          ] as const
        ).map(([id, label, icon]) => (
          <button key={id} onClick={() => setTab(id)} className={cn("flex flex-col items-center gap-0.5 py-2 text-[11px]", tab === id ? "text-primary" : "text-muted-foreground hover:text-foreground")}>
            {icon}
            {label}
          </button>
        ))}
      </nav>
    </>
  )
}

export const openWeb = (path = "/") => browser.tabs.create({ url: PUBLIC + path }).then(() => window.close())
