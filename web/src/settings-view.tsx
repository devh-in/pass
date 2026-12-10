import * as React from "react"
import { ExportCard, ForgetCard } from "@/vault-tools"
import { engine } from "@/lib/engine"
import { toast } from "sonner"

import { api, type Me } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { AddI, BackI, CloudI, ComputerI, LogoutI, MailI, PhoneI, TrashI } from "@/components/icons"
import { Brand } from "@/App"

function kb(n: number) {
  return n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`
}

function Card({ title, children, danger = false }: { title: string; children: React.ReactNode; danger?: boolean }) {
  return (
    <section className={`space-y-3 rounded-xl border p-4 ${danger ? "border-destructive/30" : ""}`}>
      <h2 className="font-heading font-semibold">{title}</h2>
      {children}
    </section>
  )
}

function Confirm({ word, label, onConfirm }: { word: string; label: string; onConfirm: () => Promise<void> }) {
  const [open, setOpen] = React.useState(false)
  const [typed, setTyped] = React.useState("")
  if (!open)
    return (
      <Button variant="destructive" onClick={() => setOpen(true)}>
        {label}
      </Button>
    )
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={`Type ${word}`} className="max-w-40" autoFocus />
      <Button variant="destructive" disabled={typed !== word} onClick={() => void onConfirm()}>
        {label}
      </Button>
      <Button variant="ghost" onClick={() => setOpen(false)}>
        Cancel
      </Button>
    </div>
  )
}

export function SettingsView({ me, onBack, refresh }: { me: Me; onBack: () => void; refresh: () => Promise<Me> }) {
  const run = async (f: () => Promise<unknown>, ok?: string) => {
    try {
      await f()
      if (ok) toast.success(ok)
      await refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    }
  }
  const pct = me.quota ? Math.min(100, (me.size / me.quota) * 100) : 0
  return (
    <div className="mx-auto max-w-2xl space-y-5 p-4 md:p-8">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon-sm" onClick={onBack}>
          <BackI />
        </Button>
        <Brand />
      </div>

      <Card title="Addresses">
        <p className="text-sm text-muted-foreground">Sign in with any of these. They all open the same vault.</p>
        <ul className="divide-y rounded-lg border">
          {me.emails.map((e) => (
            <li key={e} className="flex items-center gap-3 px-3 py-2.5 text-sm">
              <MailI size={16} className="text-muted-foreground" />
              <span className="flex-1 truncate">{e}</span>
              {me.devh === e && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">devh</span>}
              {me.emails.length > 1 && (
                <Button variant="ghost" size="icon-sm" title="Remove" onClick={() => void run(() => api.removeEmail(e), "Removed")}>
                  <TrashI size={16} />
                </Button>
              )}
            </li>
          ))}
        </ul>
        <Button variant="outline" onClick={() => location.assign("/auth/link")}>
          <AddI size={16} /> Add an address
        </Button>
      </Card>

      <Card title="Storage">
        <div className="flex items-center gap-2 text-sm">
          <CloudI size={16} className="text-muted-foreground" />
          {me.store === "drive" ? (
            <span>
              In your devh Drive (<b>devh Pass/vault.psv</b>) · {kb(me.size)} · no limit
            </span>
          ) : (
            <span>
              {kb(me.size)} of {kb(me.quota ?? 0)}
            </span>
          )}
        </div>
        {me.quota !== null && (
          <div className="h-2 overflow-hidden rounded-full bg-muted">
            <div className={`h-full rounded-full ${pct > 80 ? "bg-destructive" : "bg-primary"}`} style={{ width: `${pct}%` }} />
          </div>
        )}
        {me.quota !== null && <p className="text-xs text-muted-foreground">Add a devh.in address to keep the vault in your devh Drive with no limit.</p>}
        <p className="text-xs text-muted-foreground">Everything is encrypted on your devices before it's stored. Revision {me.rev}.</p>
      </Card>

      <Card title="Devices and browsers">
        <ul className="divide-y rounded-lg border">
          {me.sessions.map((s) => (
            <li key={s.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
              {s.kind === "app" ? <PhoneI size={16} className="text-muted-foreground" /> : <ComputerI size={16} className="text-muted-foreground" />}
              <div className="min-w-0 flex-1">
                <div className="truncate">
                  {s.name || (s.kind === "app" ? "Phone" : "Browser")}
                  {s.current && <span className="ml-2 text-xs text-primary">this one</span>}
                </div>
                <div className="text-xs text-muted-foreground">Last seen {new Date(s.seen).toLocaleString()}</div>
              </div>
              {!s.current && (
                <Button variant="ghost" size="sm" onClick={() => void run(() => api.revoke(s.id), "Signed out")}>
                  Sign out
                </Button>
              )}
            </li>
          ))}
        </ul>
        <Button variant="outline" onClick={() => void engine.signOut().then(() => location.assign("/"))}>
          <LogoutI size={16} /> Sign out here
        </Button>
      </Card>

      <ExportCard />
      <ForgetCard signedIn />

      <Card title="Danger zone" danger>
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            <b>Reset vault</b> deletes the synced copy (for a forgotten master password). Your phones keep theirs, and the
            next one to sync uploads it again.
          </p>
          <Confirm word="reset" label="Reset vault" onConfirm={() => run(() => api.resetVault(), "Synced vault deleted")} />
        </div>
        <div className="space-y-2 border-t pt-3">
          <p className="text-sm text-muted-foreground">
            <b>Delete account</b> removes the vault, every address and every sign-in.
          </p>
          <Confirm
            word="delete"
            label="Delete account"
            onConfirm={async () => {
              await api.deleteAccount()
              location.assign("/")
            }}
          />
        </div>
      </Card>
    </div>
  )
}
