import * as React from "react"
import { cn } from "@/lib/utils"
import { send, type Status } from "@/lib/msg"
import { EyeI, EyeOffI, Lock } from "./icons"
import type { Settings } from "@/lib/settings"

export function Button({
  variant = "primary",
  size = "md",
  className,
  busy,
  children,
  ...p
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "outline" | "danger"; size?: "sm" | "md" | "icon"; busy?: boolean }) {
  return (
    <button
      {...p}
      disabled={p.disabled || busy}
      className={cn(
        "inline-flex items-center justify-center gap-1.5 rounded-lg font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50",
        size === "md" && "h-9 px-3.5 text-sm",
        size === "sm" && "h-7 px-2.5 text-xs",
        size === "icon" && "size-8 shrink-0",
        variant === "primary" && "bg-primary text-primary-foreground hover:bg-primary/90",
        variant === "ghost" && "text-foreground hover:bg-muted",
        variant === "outline" && "border bg-background hover:bg-muted",
        variant === "danger" && "bg-destructive/10 text-destructive hover:bg-destructive/15",
        className
      )}
    >
      {busy ? <Spinner /> : children}
    </button>
  )
}

export function Spinner({ className }: { className?: string }) {
  return <span className={cn("inline-block size-4 animate-spin rounded-full border-2 border-current border-t-transparent", className)} />
}

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return (
    <input
      ref={ref}
      {...p}
      className={cn(
        "h-9 w-full min-w-0 rounded-lg border border-input bg-transparent px-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50",
        className
      )}
    />
  )
})

export function Secret({ value, onChange, placeholder, autoFocus, onEnter, className }: { value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean; onEnter?: () => void; className?: string }) {
  const [show, setShow] = React.useState(false)
  return (
    <div className={cn("relative", className)}>
      <Input
        type={show ? "text" : "password"}
        value={value}
        autoFocus={autoFocus}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && onEnter?.()}
        className="pr-9 font-mono"
      />
      <button type="button" tabIndex={-1} onClick={() => setShow(!show)} className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
        {show ? <EyeOffI size={16} /> : <EyeI size={16} />}
      </button>
    </div>
  )
}

export function Toggle({ on, onChange, label, hint }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <button type="button" onClick={() => onChange(!on)} className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-muted">
      <span className="min-w-0 flex-1">
        <span className="block text-sm">{label}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
      <span className={cn("relative h-5 w-9 shrink-0 rounded-full transition-colors", on ? "bg-primary" : "bg-muted-foreground/30")}>
        <span className={cn("absolute top-0.5 size-4 rounded-full bg-white shadow transition-all", on ? "left-[18px]" : "left-0.5")} />
      </span>
    </button>
  )
}

export function Favicon({ host, show = true, className }: { host: string; show?: boolean; className?: string }) {
  const [bad, setBad] = React.useState(false)
  const letter = (host || "?").replace(/^www\./, "")[0]?.toUpperCase() ?? "?"
  if (!show || !host || bad || host.includes(" ") || !host.includes("."))
    return <span className={cn("grid size-7 shrink-0 place-items-center rounded-md bg-muted text-xs font-semibold text-muted-foreground", className)}>{letter}</span>
  return <img src={`https://icons.duckduckgo.com/ip3/${host}.ico`} onError={() => setBad(true)} className={cn("size-7 shrink-0 rounded-md bg-muted object-contain p-1", className)} alt="" />
}

export function Brand({ small }: { small?: boolean }) {
  return (
    <span className="flex items-center gap-2">
      <span className={cn("grid place-items-center rounded-lg bg-primary text-primary-foreground", small ? "size-6" : "size-8")}>
        <Lock size={small ? 14 : 18} strokeWidth={2.2} />
      </span>
      <span className={cn("font-heading font-semibold tracking-tight", small ? "text-sm" : "text-base")}>
        devh <span className="text-primary">Pass</span>
      </span>
    </span>
  )
}

/** Master password (or PIN) unlock, used in the popup and inside pages. */
export function UnlockForm({ status, onDone, compact }: { status: Pick<Status, "hasPin" | "emails" | "rekeyed">; onDone: () => void; compact?: boolean }) {
  const [pw, setPw] = React.useState("")
  const [usePin, setUsePin] = React.useState(status.hasPin)
  const [err, setErr] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const go = async () => {
    if (!pw || busy) return
    setBusy(true)
    setErr("")
    try {
      await send(usePin ? { t: "unlockPin", pin: pw } : { t: "unlock", pw })
      onDone()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      setPw("")
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={cn("flex flex-col", compact ? "gap-2" : "gap-3")}>
      {status.rekeyed && !compact && <p className="rounded-lg bg-primary/10 p-2.5 text-xs">Your master password was changed on another device. Use the new one.</p>}
      <Secret value={pw} onChange={setPw} autoFocus placeholder={usePin ? "PIN" : "Master password"} onEnter={go} />
      {err && <p className="text-xs text-destructive">{err}</p>}
      <Button onClick={go} busy={busy} disabled={!pw}>
        Unlock
      </Button>
      {status.hasPin && (
        <button className="text-xs text-muted-foreground hover:text-foreground" onClick={() => (setUsePin(!usePin), setPw(""), setErr(""))}>
          {usePin ? "Use master password" : "Use PIN"}
        </button>
      )}
    </div>
  )
}

/** The colour scheme from settings and, for devh users, the Pass colour picked on profile.devh.in. */
export function useAppearance(status?: Pick<Status, "devh"> | null) {
  const [settings, setSettings] = React.useState<Settings | null>(null)
  React.useEffect(() => {
    void send<Settings>({ t: "settings" }).then(setSettings).catch(() => {})
  }, [])
  React.useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)")
    const apply = () => {
      const t = settings?.theme ?? "system"
      document.documentElement.classList.toggle("dark", t === "dark" || (t === "system" && mq.matches))
    }
    apply()
    mq.addEventListener("change", apply)
    return () => mq.removeEventListener("change", apply)
  }, [settings?.theme])
  React.useEffect(() => {
    const email = status?.devh
    if (!email) return
    const key = `accent:${email}`
    const set = (c: string) => document.documentElement.style.setProperty("--primary", c)
    const cached = localStorage.getItem(key)
    if (cached) set(cached)
    fetch(`https://profile.devh.in/api/public?email=${encodeURIComponent(email)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((p: { accents?: { pass?: string | null } } | null) => {
        const c = p?.accents?.pass
        if (c && /^#[0-9a-f]{6}$/i.test(c)) {
          set(c)
          localStorage.setItem(key, c)
        } else if (cached) {
          document.documentElement.style.removeProperty("--primary")
          localStorage.removeItem(key)
        }
      })
      .catch(() => {})
  }, [status?.devh])
  return settings
}

export function ago(t: number): string {
  if (!t) return "never"
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return new Date(t).toLocaleDateString()
}
