import * as React from "react"
import { send, type Brief } from "@/lib/msg"
import { closeFrame, mountFrame } from "@/components/frame"
import { Brand, Button, Spinner, UnlockForm, useAppearance } from "@/components/ui"
import { PasskeyI } from "@/components/icons"
import { cn } from "@/lib/utils"

type Info =
  | null
  | {
      type: "create" | "get"
      rpId: string
      locked: boolean
      hasPin: boolean
      rpName?: string
      userName?: string
      displayName?: string
      excluded?: boolean
      logins?: Brief[]
      passkeys?: { id: string; title: string; sub: string }[]
    }

function Prompt({ token }: { token: string }) {
  const [info, setInfo] = React.useState<Info | undefined>(undefined)
  const [target, setTarget] = React.useState<string>("")
  const [busy, setBusy] = React.useState(false)
  const [err, setErr] = React.useState("")
  useAppearance()
  const load = React.useCallback(() => send<Info>({ t: "pkInfo", token }).then(setInfo).catch(() => setInfo(null)), [token])
  React.useEffect(() => void load(), [load])
  React.useEffect(() => {
    if (info === null) closeFrame()
    const same = info?.logins?.find((l) => l.sub === info.userName)
    if (same) setTarget(same.id)
  }, [info])
  const cancel = (fallback: boolean, error?: string) => void send({ t: "pkCancel", token, fallback, error }).finally(closeFrame)
  React.useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && cancel(false)
    addEventListener("keydown", k)
    return () => removeEventListener("keydown", k)
  })
  const run = async (m: Record<string, unknown>) => {
    setBusy(true)
    setErr("")
    try {
      await send(m)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-3 rounded-[14px] border bg-popover p-4 text-popover-foreground">
      <div className="flex items-center">
        <Brand small />
        <span className="flex-1" />
        <button className="text-lg leading-none text-muted-foreground hover:text-foreground" onClick={() => cancel(false)} title="Cancel">
          ×
        </button>
      </div>
      {!info ? (
        <Spinner />
      ) : info.locked ? (
        <>
          <p className="text-sm">Unlock to {info.type === "create" ? "save a passkey" : "sign in with a passkey"} on {info.rpId}.</p>
          <UnlockForm compact status={{ hasPin: info.hasPin, emails: [], rekeyed: false }} onDone={load} />
          <button className="text-xs text-muted-foreground hover:text-foreground" onClick={() => cancel(true)}>
            Use another device or security key
          </button>
        </>
      ) : info.type === "create" ? (
        info.excluded ? (
          <>
            <p className="text-sm">You already have a passkey for this account on {info.rpId} in devh Pass.</p>
            <Button onClick={() => cancel(false, "InvalidStateError")}>OK</Button>
          </>
        ) : (
          <>
            <div className="flex items-center gap-3">
              <span className="grid size-10 place-items-center rounded-xl bg-primary/10 text-primary">
                <PasskeyI size={22} />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium">Save a passkey for {info.rpName}</p>
                <p className="truncate text-xs text-muted-foreground">{info.userName || info.displayName}</p>
              </div>
            </div>
            {!!info.logins?.length && (
              <select value={target} onChange={(e) => setTarget(e.target.value)} className="h-9 rounded-lg border bg-background px-2 text-sm">
                <option value="">As a new login</option>
                {info.logins.map((l) => (
                  <option key={l.id} value={l.id}>
                    Add to {l.title}
                    {l.sub ? ` (${l.sub})` : ""}
                  </option>
                ))}
              </select>
            )}
            {err && <p className="text-xs text-destructive">{err}</p>}
            <Button onClick={() => void run({ t: "pkCreateDo", token, itemId: target || null })} busy={busy}>
              Save passkey
            </Button>
            <button className="text-xs text-muted-foreground hover:text-foreground" onClick={() => cancel(true)}>
              Use another device or security key
            </button>
          </>
        )
      ) : (
        <>
          <p className="text-sm">Sign in to {info.rpId} with</p>
          <div className="flex flex-col gap-1">
            {info.passkeys?.map((p, i) => (
              <button
                key={p.id}
                autoFocus={i === 0}
                disabled={busy}
                onClick={() => void run({ t: "pkGetDo", token, credentialId: p.id })}
                className={cn("flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none")}
              >
                <PasskeyI size={18} className="text-primary" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{p.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">{p.sub}</span>
                </span>
              </button>
            ))}
          </div>
          {err && <p className="text-xs text-destructive">{err}</p>}
          <button className="text-xs text-muted-foreground hover:text-foreground" onClick={() => cancel(true)}>
            Use another device or security key
          </button>
        </>
      )}
    </div>
  )
}

mountFrame(Prompt)
