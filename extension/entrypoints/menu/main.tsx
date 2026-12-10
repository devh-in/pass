import * as React from "react"
import { send, type Brief, type MenuKind } from "@/lib/msg"
import { closeFrame, mountFrame } from "@/components/frame"
import { Brand, Button, Favicon, Secret, Spinner, UnlockForm, useAppearance } from "@/components/ui"
import { KeyI, PasskeyI, RefreshI, CardI, UserI, TwoFaI } from "@/components/icons"
import { cn } from "@/lib/utils"

type Data = {
  kind: MenuKind
  host: string
  locked: boolean
  signedIn: boolean
  hasPin: boolean
  favicons: boolean
  items: Brief[]
  passkeys: { id: string; title: string; sub: string }[]
  suggestion?: string
}

function Menu({ token }: { token: string }) {
  const [d, setD] = React.useState<Data | null>(null)
  const [err, setErr] = React.useState("")
  const [ask, setAsk] = React.useState<string | null>(null)
  const [sel, setSel] = React.useState(0)
  const [sugg, setSugg] = React.useState("")
  useAppearance()
  const load = React.useCallback(
    () =>
      send<Data>({ t: "menuData", token })
        .then((x) => {
          setD(x)
          setSugg(x.suggestion ?? "")
        })
        .catch((e: Error) => setErr(e.message)),
    [token]
  )
  React.useEffect(() => void load(), [load])

  const pick = async (id: string) => {
    try {
      await send({ t: "menuFill", token, id })
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e)
      if (m === "reprompt") setAsk(id)
      else setErr(m)
    }
  }
  const rows: (() => void)[] = []
  if (d && !d.locked) {
    d.passkeys.forEach((p) => rows.push(() => void send({ t: "menuPasskey", token, credentialId: p.id }).catch((e: Error) => setErr(e.message))))
    if (d.kind === "newpw" && sugg) rows.push(() => void send({ t: "menuGen", token, value: sugg }))
    d.items.forEach((i) => rows.push(() => void pick(i.id)))
  }

  React.useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeFrame()
      else if (e.key === "ArrowDown") (e.preventDefault(), setSel((s) => Math.min(rows.length - 1, s + 1)))
      else if (e.key === "ArrowUp") (e.preventDefault(), setSel((s) => Math.max(0, s - 1)))
      else if (e.key === "Enter" && rows[sel] && !(e.target instanceof HTMLInputElement)) rows[sel]()
    }
    addEventListener("keydown", k)
    const f = (e: MessageEvent) => e.data?.devhPass === "focus" && window.focus()
    addEventListener("message", f)
    return () => (removeEventListener("keydown", k), removeEventListener("message", f))
  })

  let n = -1
  const kindIcon = d?.kind === "card" ? <CardI size={16} /> : d?.kind === "identity" ? <UserI size={16} /> : d?.kind === "totp" ? <TwoFaI size={16} /> : <KeyI size={16} />
  return (
    <div className="overflow-hidden rounded-xl border bg-popover text-popover-foreground">
      {!d ? (
        <div className="grid h-16 place-items-center">{err ? <p className="text-xs text-muted-foreground">{err}</p> : <Spinner />}</div>
      ) : !d.signedIn ? (
        <div className="flex flex-col gap-2 p-3">
          <Brand small />
          <p className="text-xs text-muted-foreground">Sign in to fill passwords, codes and passkeys here.</p>
          <Button size="sm" onClick={() => void send({ t: "signIn" })}>
            Sign in
          </Button>
        </div>
      ) : d.locked ? (
        <div className="flex flex-col gap-2 p-3">
          <Brand small />
          <UnlockForm compact status={{ hasPin: d.hasPin, emails: [], rekeyed: false }} onDone={load} />
        </div>
      ) : ask ? (
        <Reprompt
          onOk={() => {
            const id = ask
            setAsk(null)
            void pick(id)
          }}
        />
      ) : (
        <div className="scroll-thin max-h-[372px] overflow-y-auto p-1">
          {d.passkeys.map((p) => {
            n++
            const i = n
            return (
              <Row key={p.id} active={sel === i} onHover={() => setSel(i)} onClick={() => rows[i]()} icon={<span className="grid size-7 place-items-center rounded-md bg-primary/10 text-primary"><PasskeyI size={16} /></span>} title={p.title} sub={`Passkey · ${p.sub}`} />
            )
          })}
          {d.kind === "newpw" && sugg && (() => {
            n++
            const i = n
            return (
              <div className={cn("flex items-center gap-2 rounded-lg px-2 py-1.5", sel === i && "bg-muted")} onMouseEnter={() => setSel(i)}>
                <button className="flex min-w-0 flex-1 items-center gap-2.5 text-left" onClick={() => rows[i]()}>
                  <span className="grid size-7 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
                    <KeyI size={16} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">Use a strong password</span>
                    <span className="block truncate font-mono text-xs text-muted-foreground">{sugg}</span>
                  </span>
                </button>
                <button title="Another" className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-background" onClick={() => void send<string>({ t: "generate" }).then(setSugg)}>
                  <RefreshI size={14} />
                </button>
              </div>
            )
          })()}
          {d.items.map((it) => {
            n++
            const i = n
            return (
              <Row
                key={it.id}
                active={sel === i}
                onHover={() => setSel(i)}
                onClick={() => rows[i]()}
                icon={d.kind === "login" || d.kind === "newpw" || d.kind === "totp" ? <Favicon host={it.host} show={d.favicons} /> : <span className="grid size-7 place-items-center rounded-md bg-muted text-muted-foreground">{kindIcon}</span>}
                title={it.title}
                sub={d.kind === "totp" ? "Fill the 2FA code" : it.sub}
              />
            )
          })}
          {!d.items.length && !d.passkeys.length && d.kind !== "newpw" && (
            <p className="px-3 py-3 text-xs text-muted-foreground">
              {d.kind === "card" ? "No cards in your vault." : d.kind === "identity" ? "No identities in your vault." : `No logins for ${d.host || "this site"}. devh Pass offers to save one when you sign in.`}
            </p>
          )}
          {err && <p className="px-3 py-1 text-xs text-destructive">{err}</p>}
          <div className="flex items-center justify-between border-t px-2 pt-1.5 pb-0.5">
            <Brand small />
            <button className="text-[11px] text-muted-foreground hover:text-foreground" onClick={closeFrame}>
              Esc
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function Row({ icon, title, sub, onClick, active, onHover }: { icon: React.ReactNode; title: string; sub: string; onClick: () => void; active: boolean; onHover: () => void }) {
  return (
    <button onClick={onClick} onMouseEnter={onHover} className={cn("flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left", active && "bg-muted")}>
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{title}</span>
        <span className="block truncate text-xs text-muted-foreground">{sub}</span>
      </span>
    </button>
  )
}

function Reprompt({ onOk }: { onOk: () => void }) {
  const [pw, setPw] = React.useState("")
  const [bad, setBad] = React.useState(false)
  const go = async () => ((await send<boolean>({ t: "verify", pw }).catch(() => false)) ? onOk() : setBad(true))
  return (
    <div className="flex flex-col gap-2 p-3">
      <p className="text-xs text-muted-foreground">This login asks for your master password first.</p>
      <Secret value={pw} onChange={(v) => (setPw(v), setBad(false))} autoFocus placeholder="Master password" onEnter={go} />
      {bad && <p className="text-xs text-destructive">That's not it.</p>}
      <Button size="sm" onClick={go} disabled={!pw}>
        Fill
      </Button>
    </div>
  )
}

mountFrame(Menu)
