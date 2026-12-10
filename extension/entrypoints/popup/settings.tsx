import * as React from "react"
import { browser } from "wxt/browser"
import { send, type Settings, type Status } from "@/lib/msg"
import type { Item as VaultItem, UriMatch } from "@/lib/model"
import { download, exportName, toBitwardenJson } from "@/lib/export"
import { Button, Input, Secret, Toggle, ago } from "@/components/ui"
import { useStatus } from "@/components/hooks"
import { TrashI } from "@/components/icons"
import { openWeb } from "./App"

export function SettingsView() {
  const [s, setS] = React.useState<Settings | null>(null)
  const [status] = useStatus(2000)
  React.useEffect(() => void send<Settings>({ t: "settings" }).then(setS), [])
  const upd = (p: Partial<Settings>) => {
    setS((x) => (x ? { ...x, ...p } : x))
    void send({ t: "setSettings", settings: p })
    if (p.theme) document.documentElement.classList.toggle("dark", p.theme === "dark" || (p.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches))
  }
  if (!s || !status) return null
  return (
    <div className="flex flex-col gap-4 p-3">
      {status.signedIn ? (
        <Section title="Account">
          <div className="px-3 py-1">
            {status.emails.map((e) => (
              <div key={e} className="truncate text-sm">
                {e}
              </div>
            ))}
            <div className="mt-1 text-xs text-muted-foreground">
              {status.syncing ? "Syncing…" : `Synced ${ago(status.lastSync)}`} · {status.count} items
            </div>
          </div>
          <Item onClick={() => void send({ t: "sync" })}>Sync now</Item>
          <Item onClick={() => void openWeb("/settings")}>Addresses, devices and storage</Item>
          <Item onClick={() => void openWeb("/")}>Open pass.devh.in</Item>
        </Section>
      ) : (
        <Section title="Sync">
          <div className="px-3 py-1 text-xs leading-relaxed text-muted-foreground">
            {status.count} items, kept in this browser only. Sign in to pass.devh.in to have them on your phone (SexyWallet) and other browsers, end-to-end encrypted.
          </div>
          <Item onClick={() => void send({ t: "signIn" }).then(() => window.close())}>Sign in to sync</Item>
        </Section>
      )}

      <Section title="Locking">
        <Row label="Lock after">
          <select value={s.lockMinutes} onChange={(e) => upd({ lockMinutes: Number(e.target.value) })} className="h-8 rounded-lg border bg-background px-2 text-sm">
            {[1, 5, 15, 30, 60, 240].map((m) => (
              <option key={m} value={m}>
                {m < 60 ? `${m} min` : `${m / 60} h`} idle
              </option>
            ))}
            <option value={0}>Browser restart</option>
          </select>
        </Row>
        <Toggle label="Lock when the computer locks" on={s.lockOnSleep} onChange={(v) => upd({ lockOnSleep: v })} />
        <Pin status={status} />
        <Item onClick={() => void send({ t: "lock" })}>Lock now</Item>
      </Section>

      <Section title="Filling">
        <Toggle label="Menu in login fields" hint="Logins, 2FA codes, cards and identities, right in the page" on={s.inlineMenu} onChange={(v) => upd({ inlineMenu: v })} />
        {s.inlineMenu && <Toggle label="Open it when a field gets focus" hint="Otherwise click the devh Pass icon in the field" on={s.menuOnFocus} onChange={(v) => upd({ menuOnFocus: v })} />}
        <Toggle label="Fill on page load" hint="Fills the login you used last as soon as a login page opens" on={s.autofillOnLoad} onChange={(v) => upd({ autofillOnLoad: v })} />
        <Toggle label="Copy the 2FA code after filling" on={s.copyTotp} onChange={(v) => upd({ copyTotp: v })} />
        <Toggle label="Use devh Pass for passkeys" hint="Saved in your vault, so they work on your other devices" on={s.passkeys} onChange={(v) => upd({ passkeys: v })} />
        <Row label="Match websites by">
          <select value={s.defaultMatch} onChange={(e) => upd({ defaultMatch: e.target.value as UriMatch })} className="h-8 rounded-lg border bg-background px-2 text-sm">
            <option value="DOMAIN">Base domain</option>
            <option value="HOST">Host</option>
            <option value="STARTS_WITH">Starts with</option>
            <option value="EXACT">Exact</option>
          </select>
        </Row>
      </Section>

      <Section title="Saving">
        <Toggle label="Offer to save new and changed logins" on={s.savePrompts} onChange={(v) => upd({ savePrompts: v })} />
        <NeverList list={s.neverDomains} onChange={(neverDomains) => upd({ neverDomains })} />
      </Section>

      <Section title="Clipboard and look">
        <Row label="Clear copied secrets">
          <select value={s.clearClipboard} onChange={(e) => upd({ clearClipboard: Number(e.target.value) })} className="h-8 rounded-lg border bg-background px-2 text-sm">
            {[30, 60, 120, 300].map((n) => (
              <option key={n} value={n}>
                after {n < 60 ? `${n} s` : `${n / 60} min`}
              </option>
            ))}
            <option value={0}>Never</option>
          </select>
        </Row>
        <Row label="Theme">
          <select value={s.theme} onChange={(e) => upd({ theme: e.target.value as Settings["theme"] })} className="h-8 rounded-lg border bg-background px-2 text-sm">
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </Row>
        <Toggle label="Show website icons" on={s.favicons} onChange={(v) => upd({ favicons: v })} />
      </Section>

      <Section title="Keyboard">
        <div className="px-3 py-1 text-xs leading-relaxed text-muted-foreground">
          Ctrl+Shift+L fills the login · Ctrl+Shift+9 makes a password and copies it · Ctrl+Shift+Y opens devh Pass
        </div>
        {!import.meta.env.FIREFOX && <Item onClick={() => void browser.tabs.create({ url: "chrome://extensions/shortcuts" })}>Change shortcuts</Item>}
      </Section>

      <Section title="Vault">
        <Export />
        {status.signedIn && (
          <Item danger onClick={() => confirm("Stop syncing this browser? Its vault stays here.") && void send({ t: "signOut" })}>
            Sign out (stop syncing)
          </Item>
        )}
        <Item
          danger
          onClick={() =>
            confirm(status.signedIn ? "Delete the vault from this browser? The synced copy on pass.devh.in stays." : "Delete this vault? It's only in this browser: export it first if you want to keep anything.") &&
            void send({ t: "wipe" })
          }
        >
          Delete this browser's vault
        </Item>
      </Section>
      <p className="px-1 pb-2 text-center text-[11px] text-muted-foreground">devh Pass {browser.runtime.getManifest().version}</p>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-1 px-3 text-xs font-medium text-muted-foreground">{title}</h3>
      <div className="flex flex-col rounded-xl border py-1">{children}</div>
    </section>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-3 py-1.5">
      <span className="flex-1 text-sm">{label}</span>
      {children}
    </div>
  )
}

function Item({ children, onClick, danger }: { children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button onClick={onClick} className={`rounded-lg px-3 py-2 text-left text-sm hover:bg-muted ${danger ? "text-destructive" : ""}`}>
      {children}
    </button>
  )
}

function Pin({ status }: { status: Status }) {
  const [editing, setEditing] = React.useState(false)
  const [pin, setPin] = React.useState("")
  const [kept, setKept] = React.useState(!!status.pinKept)
  React.useEffect(() => setKept(!!status.pinKept), [status.pinKept])
  if (status.hasPin)
    return (
      <>
        <Toggle label="Unlock with a PIN" hint="Instead of the master password" on onChange={() => void send({ t: "setPin", pin: null })} />
        <Toggle
          label="Ask for the master password after a browser restart"
          hint={kept ? "Off: the PIN keeps working after restarts" : "On: the PIN works until the browser closes"}
          on={!kept}
          onChange={(on: boolean) => {
            setKept(!on)
            void send({ t: "keepPin", keep: !on })
          }}
        />
      </>
    )
  if (!editing) return <Toggle label="Unlock with a PIN" hint="Instead of the master password" on={false} onChange={() => setEditing(true)} />
  return (
    <div className="flex gap-2 px-3 py-1.5">
      <Secret className="flex-1" value={pin} onChange={setPin} autoFocus placeholder="PIN (4+ characters)" />
      <Button disabled={pin.length < 4} onClick={() => void send({ t: "setPin", pin }).then(() => (setEditing(false), setPin("")))}>
        Set
      </Button>
    </div>
  )
}

function NeverList({ list, onChange }: { list: string[]; onChange: (l: string[]) => void }) {
  const [add, setAdd] = React.useState("")
  return (
    <div className="px-3 py-1.5">
      <div className="mb-1 text-sm">Never offer to save on</div>
      {list.map((d) => (
        <div key={d} className="flex items-center gap-2 py-0.5">
          <span className="flex-1 truncate text-sm text-muted-foreground">{d}</span>
          <button className="text-muted-foreground hover:text-destructive" onClick={() => onChange(list.filter((x) => x !== d))}>
            <TrashI size={14} />
          </button>
        </div>
      ))}
      <div className="mt-1 flex gap-2">
        <Input value={add} onChange={(e) => setAdd(e.target.value)} placeholder="example.com" className="h-8" />
        <Button size="sm" variant="outline" disabled={!add.trim()} onClick={() => (onChange([...new Set([...list, add.trim().toLowerCase()])]), setAdd(""))}>
          Add
        </Button>
      </div>
    </div>
  )
}

function Export() {
  const [ask, setAsk] = React.useState(false)
  const [pw, setPw] = React.useState("")
  const [err, setErr] = React.useState("")
  const go = async () => {
    if (!(await send<boolean>({ t: "verify", pw }).catch(() => false))) return setErr("That's not the master password")
    const { items } = await send<{ items: VaultItem[] }>({ t: "items" })
    download(exportName(), toBitwardenJson(items))
    setAsk(false)
    setPw("")
  }
  if (!ask) return <Item onClick={() => setAsk(true)}>Export (Bitwarden JSON)</Item>
  return (
    <div className="flex flex-col gap-2 px-3 py-1.5">
      <p className="text-xs text-muted-foreground">Bitwarden's JSON: SexyWallet, Bitwarden and most password managers import it. Everything in it is readable.</p>
      <Secret value={pw} onChange={(v) => (setPw(v), setErr(""))} autoFocus placeholder="Master password" onEnter={go} />
      {err && <p className="text-xs text-destructive">{err}</p>}
      <Button disabled={!pw} onClick={go}>
        Export
      </Button>
    </div>
  )
}
