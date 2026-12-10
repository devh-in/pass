import * as React from "react"
import { send } from "@/lib/msg"
import { closeFrame, mountFrame } from "@/components/frame"
import { Brand, Button, Spinner, UnlockForm, useAppearance } from "@/components/ui"

type Info = { type: "add" | "update"; host: string; username: string; locked: boolean; title?: string; hasPin?: boolean } | null

function Bar({ token }: { token: string }) {
  const [info, setInfo] = React.useState<Info | undefined>(undefined)
  const [done, setDone] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  useAppearance()
  const load = React.useCallback(() => send<Info>({ t: "barInfo", token }).then(setInfo).catch(() => setInfo(null)), [token])
  React.useEffect(() => void load(), [load])
  React.useEffect(() => {
    if (info === null) closeFrame()
  }, [info])
  React.useEffect(() => {
    const t = setTimeout(closeFrame, 90_000)
    return () => clearTimeout(t)
  }, [])
  const act = async (a: "save" | "never" | "dismiss") => {
    setBusy(true)
    try {
      await send({ t: "barAct", token, act: a })
      if (a === "dismiss") return closeFrame()
      setDone(a === "never" ? `devh Pass won't ask on ${info?.host} again.` : info?.type === "update" ? "Password updated." : "Saved to devh Pass.")
      setTimeout(closeFrame, 1800)
    } catch (e) {
      setDone(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-3 rounded-[14px] border bg-popover p-4 text-popover-foreground">
      <div className="flex items-center">
        <Brand small />
        <span className="flex-1" />
        <button className="text-lg leading-none text-muted-foreground hover:text-foreground" onClick={() => void act("dismiss")} title="Not now">
          ×
        </button>
      </div>
      {!info ? (
        <Spinner />
      ) : done ? (
        <p className="text-sm">{done}</p>
      ) : info.locked ? (
        <>
          <p className="text-sm">Unlock to {info.type === "update" ? "update the password" : "save this login"} for {info.host}.</p>
          <UnlockForm compact status={{ hasPin: !!info.hasPin, emails: [], rekeyed: false }} onDone={load} />
        </>
      ) : (
        <>
          <p className="text-sm">
            {info.type === "update" ? (
              <>
                Update the password for <b>{info.title || info.host}</b>
                {info.username && <> ({info.username})</>}?
              </>
            ) : (
              <>
                Save this login for <b>{info.host}</b>
                {info.username && <> as {info.username}</>}?
              </>
            )}
          </p>
          <div className="flex gap-2">
            <Button className="flex-1" onClick={() => void act("save")} busy={busy}>
              {info.type === "update" ? "Update" : "Save"}
            </Button>
            {info.type === "add" && (
              <Button variant="outline" onClick={() => void act("never")}>
                Never here
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

mountFrame(Bar)
