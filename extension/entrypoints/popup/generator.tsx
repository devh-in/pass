import * as React from "react"
import { browser } from "wxt/browser"
import { send, type Settings } from "@/lib/msg"
import { DEFAULT_GEN, generate, strength, username, type GenOptions, type UserKind } from "@/lib/gen"
import { copy } from "@/components/hooks"
import { Button, Input, Toggle, ago } from "@/components/ui"
import { CopyI, RefreshI } from "@/components/icons"
import { cn } from "@/lib/utils"
import { StrengthBar } from "./App"

type Mode = "password" | "passphrase" | "username"

export function GeneratorView() {
  const [o, setO] = React.useState<GenOptions | null>(null)
  const [mode, setMode] = React.useState<Mode>("password")
  const [uk, setUk] = React.useState<UserKind>("WORD")
  const [email, setEmail] = React.useState("")
  const [value, setValue] = React.useState("")
  const [copied, setCopied] = React.useState(false)
  const [history, setHistory] = React.useState<{ password: string; changed: number }[]>([])

  React.useEffect(() => {
    void send<Settings>({ t: "settings" }).then((s) => {
      setO(s.gen ?? DEFAULT_GEN)
      setMode(s.gen?.passphrase ? "passphrase" : "password")
    })
    void send<{ password: string; changed: number }[]>({ t: "history" }).then(setHistory)
    void send<{ emails: string[] }>({ t: "status" }).then((s) => setEmail(s.emails[0] ?? ""))
  }, [])

  const make = React.useCallback(() => {
    if (!o) return
    setCopied(false)
    if (mode === "username") setValue(username(uk, email, email.split("@")[1] ?? ""))
    else setValue(generate({ ...o, passphrase: mode === "passphrase" }))
  }, [o, mode, uk, email])
  React.useEffect(make, [make])

  const upd = (p: Partial<GenOptions>) => {
    if (!o) return
    const next = { ...o, ...p }
    setO(next)
    void send({ t: "setSettings", settings: { gen: next } })
  }
  const doCopy = async () => {
    await copy(value, mode !== "username")
    setCopied(true)
    if (mode !== "username") {
      const h = [{ password: value, changed: Date.now() }, ...history].slice(0, 50)
      setHistory(h)
      await browser.storage.local.set({ genHistory: h })
    }
  }
  if (!o) return null
  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
        {(["password", "passphrase", "username"] as Mode[]).map((m) => (
          <button
            key={m}
            onClick={() => {
              setMode(m)
              if (m !== "username") upd({ passphrase: m === "passphrase" })
            }}
            className={cn("rounded-md py-1 text-xs capitalize", mode === m ? "bg-background shadow-sm" : "text-muted-foreground")}
          >
            {m}
          </button>
        ))}
      </div>
      <div className="rounded-xl border p-3">
        <div className="min-h-[3rem] font-mono text-base break-all">{value}</div>
        {mode !== "username" && (
          <div className="mt-2">
            <StrengthBar value={strength(value)} />
          </div>
        )}
        <div className="mt-3 flex gap-2">
          <Button className="flex-1" onClick={doCopy}>
            <CopyI size={15} /> {copied ? "Copied" : "Copy"}
          </Button>
          <Button variant="outline" size="icon" onClick={make} title="Again">
            <RefreshI size={15} />
          </Button>
        </div>
      </div>
      {mode === "password" && (
        <div className="flex flex-col gap-1">
          <label className="flex items-center gap-3 px-3 text-sm">
            Length
            <input type="range" min={8} max={64} value={o.length} onChange={(e) => upd({ length: Number(e.target.value) })} className="flex-1 accent-[var(--primary)]" />
            <span className="w-6 text-right font-mono">{o.length}</span>
          </label>
          <Toggle label="A–Z" on={o.upper} onChange={(v) => upd({ upper: v })} />
          <Toggle label="a–z" on={o.lower} onChange={(v) => upd({ lower: v })} />
          <Toggle label="0–9" on={o.digits} onChange={(v) => upd({ digits: v })} />
          <Toggle label="!@#$%^&*" on={o.symbols} onChange={(v) => upd({ symbols: v })} />
          <Toggle label="Avoid look-alikes" hint="No I, l, 1, O, 0" on={o.avoidAmbiguous} onChange={(v) => upd({ avoidAmbiguous: v })} />
        </div>
      )}
      {mode === "passphrase" && (
        <div className="flex flex-col gap-1">
          <label className="flex items-center gap-3 px-3 text-sm">
            Words
            <input type="range" min={3} max={12} value={o.words} onChange={(e) => upd({ words: Number(e.target.value) })} className="flex-1 accent-[var(--primary)]" />
            <span className="w-6 text-right font-mono">{o.words}</span>
          </label>
          <label className="flex items-center gap-3 px-3 text-sm">
            Separator
            <Input value={o.separator} maxLength={3} onChange={(e) => upd({ separator: e.target.value })} className="h-8 w-16 text-center font-mono" />
          </label>
          <Toggle label="Capitalise" on={o.capitalize} onChange={(v) => upd({ capitalize: v })} />
          <Toggle label="Include a number" on={o.withNumber} onChange={(v) => upd({ withNumber: v })} />
        </div>
      )}
      {mode === "username" && (
        <div className="flex flex-col gap-2">
          <select value={uk} onChange={(e) => setUk(e.target.value as UserKind)} className="h-9 rounded-lg border bg-background px-2 text-sm">
            <option value="WORD">Random word</option>
            <option value="PLUS">Plus-addressed email</option>
            <option value="CATCHALL">Catch-all email</option>
            <option value="RANDOM">Random characters</option>
          </select>
          {(uk === "PLUS" || uk === "CATCHALL") && <Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder={uk === "PLUS" ? "you@example.com" : "you@your-domain.com"} />}
        </div>
      )}
      {history.length > 0 && mode !== "username" && (
        <details className="rounded-lg border px-3 py-2">
          <summary className="cursor-pointer text-xs text-muted-foreground">Generated before ({history.length})</summary>
          {history.slice(0, 20).map((h, n) => (
            <div key={n} className="mt-1.5 flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{h.password}</span>
              <span className="text-[11px] text-muted-foreground">{ago(h.changed)}</span>
              <button className="text-muted-foreground hover:text-foreground" onClick={() => void copy(h.password)}>
                <CopyI size={13} />
              </button>
            </div>
          ))}
          <button className="mt-2 text-xs text-destructive" onClick={() => void send({ t: "clearHistory" }).then(() => setHistory([]))}>
            Clear
          </button>
        </details>
      )}
    </div>
  )
}
