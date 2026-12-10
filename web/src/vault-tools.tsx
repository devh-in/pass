// Export, signing in to sync, and deleting this browser's copy: for signed-in and signed-out vaults alike.
import * as React from "react"
import { toast } from "sonner"
import { engine } from "@/lib/engine"
import { download, exportName, toBitwardenJson } from "@core/export"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { BackI } from "@/components/icons"
import { Brand } from "@/App"

export function ExportCard() {
  const [ask, setAsk] = React.useState(false)
  const [pw, setPw] = React.useState("")
  const [err, setErr] = React.useState("")
  const go = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!(await engine.verify(pw))) return setErr("That's not the master password")
    download(exportName(), toBitwardenJson([...engine.items.values()]))
    toast.success("Exported")
    setAsk(false)
    setPw("")
  }
  return (
    <section className="space-y-3 rounded-xl border p-4">
      <h2 className="font-heading font-semibold">Export</h2>
      <p className="text-sm text-muted-foreground">
        A Bitwarden JSON file: SexyWallet, Bitwarden and most password managers import it. Everything in it is readable, passwords and passkeys included.
      </p>
      {ask ? (
        <form onSubmit={go} className="flex flex-wrap gap-2">
          <Input type="password" autoFocus placeholder="Master password" value={pw} onChange={(e) => (setPw(e.target.value), setErr(""))} className="max-w-xs" />
          <Button type="submit" disabled={!pw}>
            Export
          </Button>
          {err && <p className="w-full text-sm text-destructive">{err}</p>}
        </form>
      ) : (
        <Button variant="outline" onClick={() => setAsk(true)}>
          Export vault
        </Button>
      )}
    </section>
  )
}

export function ForgetCard({ signedIn }: { signedIn: boolean }) {
  return (
    <section className="space-y-3 rounded-xl border border-destructive/30 p-4">
      <h2 className="font-heading font-semibold text-destructive">This browser's copy</h2>
      <p className="text-sm text-muted-foreground">
        {signedIn
          ? "Deletes the vault from this browser. The synced copy on pass.devh.in stays."
          : "The vault lives only in this browser. Deleting it can't be undone: export it first if you want to keep anything."}
      </p>
      <Button
        variant="destructive"
        onClick={async () => {
          if (!confirm(signedIn ? "Delete the vault from this browser?" : "Delete this vault for good?")) return
          await engine.wipe()
          location.assign("/")
        }}
      >
        Delete from this browser
      </Button>
    </section>
  )
}

/** Settings without an account: sync, export, delete. */
export function LocalSettings({ onBack }: { onBack: () => void }) {
  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4 md:p-8">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon-sm" onClick={onBack}>
          <BackI />
        </Button>
        <Brand />
      </div>
      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="font-heading font-semibold">Sync</h2>
        <p className="text-sm text-muted-foreground">
          This vault is kept in this browser only. Sign in to have it on your phone (SexyWallet) and in the browser extension, end-to-end encrypted. If your account already has a vault, you
          choose whether to merge them.
        </p>
        <Button onClick={() => location.assign(`/auth/login?next=${encodeURIComponent("/")}`)}>Sign in to sync</Button>
      </section>
      <ExportCard />
      <ForgetCard signedIn={false} />
    </div>
  )
}
