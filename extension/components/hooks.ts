import * as React from "react"
import { send, type Status } from "@/lib/msg"
import type { Item, Meta } from "@/lib/model"
import { parseTotp, remaining, totpCode } from "@/lib/totp"

export function useStatus(poll = 1500) {
  const [s, setS] = React.useState<Status | null>(null)
  const load = React.useCallback(() => send<Status>({ t: "status" }).then(setS).catch(() => {}), [])
  React.useEffect(() => {
    void load()
    const id = setInterval(load, poll)
    return () => clearInterval(id)
  }, [load, poll])
  return [s, load] as const
}

export type VaultData = { items: Item[]; meta: Meta; used: Record<string, number>; failed: number }

export function useVault(stamp: unknown) {
  const [v, setV] = React.useState<VaultData | null>(null)
  const load = React.useCallback(() => send<VaultData>({ t: "items" }).then(setV).catch(() => {}), [])
  React.useEffect(() => {
    void load()
  }, [load, stamp])
  return [v, load] as const
}

export function useTotp(secret?: string) {
  const t = React.useMemo(() => (secret ? parseTotp(secret) : null), [secret])
  const [code, setCode] = React.useState("")
  const [left, setLeft] = React.useState(30)
  React.useEffect(() => {
    if (!t) return
    let alive = true
    const tick = async () => {
      const c = await totpCode(t)
      if (alive) {
        setCode(c)
        setLeft(remaining(t))
      }
    }
    void tick()
    const id = setInterval(tick, 1000)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [t])
  return t ? { code, left, period: t.period } : null
}

export async function copy(text: string, secret = true) {
  await navigator.clipboard.writeText(text)
  void send({ t: "copied", secret }).catch(() => {})
}
