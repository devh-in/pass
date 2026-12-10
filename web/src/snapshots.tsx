// The last data each bank plugin read on the phone, kept inside the wallet item (kotakData, sliceData, sbiData,
// hdfcData) and synced with it. Read-only here: signing in to the bank happens on a device.
import * as React from "react"

import { inr, wf, type Item } from "@/lib/model"
import { cn } from "@/lib/utils"
import { ClockI } from "@/components/icons"

type Txn = { key: string; when: string; party: string; via?: string; amount: number }

type Snap = {
  name: string
  syncedAt: number
  balances: { label: string; value: string; hint?: string }[]
  txns: Txn[]
  extra?: { label: string; value: string }[]
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function parse(raw: string): any {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function kotak(d: any): Snap {
  const a = d.account ?? {}
  return {
    name: "Kotak 811",
    syncedAt: d.syncedAt ?? 0,
    balances: [
      { label: "Available", value: inr(a.available ?? 0) },
      ...(a.swept ? [{ label: "In ActivMoney", value: inr(a.swept) }] : []),
      ...(d.cashback?.total ? [{ label: "Cashback earned", value: inr(d.cashback.total) }] : []),
    ],
    txns: (d.txns ?? []).map((t: any) => ({
      key: t.id || `${t.date}|${t.time}|${t.amount}`,
      when: t.epochMillis ? new Date(t.epochMillis).toLocaleString() : `${t.date} ${t.time ?? ""}`,
      party: t.party || t.text,
      via: t.via,
      amount: t.amount,
    })),
    extra: [
      { label: "Account", value: a.number },
      { label: "IFSC", value: a.ifsc },
      { label: "UPI IDs", value: (d.vpas ?? []).join(", ") },
      { label: "CIBIL", value: d.cibil?.score ? String(d.cibil.score) : "" },
    ],
  }
}

function slice(d: any): Snap {
  return {
    name: "slice",
    syncedAt: d.syncedAt ?? 0,
    balances: [
      ...(d.accounts ?? []).map((a: any) => ({ label: a.name || a.type, value: inr(a.balance), hint: a.masked })),
      ...(d.cardDue ? [{ label: "Card due", value: d.cardDue }] : []),
      ...(d.cardUsed ? [{ label: "Card used", value: d.cardUsed, hint: d.cardTotal ? `of ${d.cardTotal}` : undefined }] : []),
    ],
    txns: (d.txns ?? []).map((t: any) => ({ key: t.id || `${t.date}${t.amount}`, when: t.date, party: t.name, via: t.status, amount: t.credit ? Math.abs(t.amount) : -Math.abs(t.amount) })),
    extra: [
      { label: "UPI ID", value: d.vpa },
      { label: "Savings rate", value: d.savingsRate },
      { label: "CIBIL", value: d.cibil?.score ? String(d.cibil.score) : "" },
    ],
  }
}

function sbi(d: any): Snap {
  const txns: Txn[] = Object.entries(d.txns ?? {}).flatMap(([acct, l]: [string, any]) =>
    (l as any[]).map((t, i) => ({ key: `${acct}|${i}|${t.date}|${t.amount}`, when: `${t.date}${t.time ? " " + t.time : ""}`, party: t.party || t.text, via: t.via, amount: t.amount }))
  )
  return {
    name: "SBI",
    syncedAt: d.syncedAt ?? 0,
    balances: [
      ...(d.accounts ?? []).map((a: any) => ({ label: a.product || "Account", value: inr(a.balance), hint: a.number ? `•••• ${String(a.number).slice(-4)}` : undefined })),
      ...(d.loans ?? []).map((l: any) => ({ label: l.name || l.product || "Loan", value: inr(l.outstanding), hint: l.emi ? `EMI ${inr(l.emi)}` : undefined })),
    ],
    txns,
  }
}

function hdfc(d: any): Snap {
  const stated = [...(d.balances ?? [])].sort((a: any, b: any) => b.effective - a.effective)[0]
  const since = stated ? (d.txns ?? []).filter((t: any) => t.at > stated.effective).reduce((s: number, t: any) => s + t.amount, 0) : 0
  return {
    name: "HDFC Bank",
    syncedAt: d.syncedAt ?? 0,
    balances: stated ? [{ label: "Balance", value: inr(stated.amount + since), hint: `HDFC said ${inr(stated.amount)} on ${stated.date}` }] : [],
    txns: [...(d.txns ?? [])]
      .sort((a: any, b: any) => b.at - a.at)
      .map((t: any) => ({ key: `${t.at}|${t.amount}|${t.ref}`, when: t.at ? new Date(t.at).toLocaleString() : t.date, party: t.party || t.handle, via: t.via, amount: t.amount })),
    extra: [
      { label: "Account", value: d.number },
      { label: "IFSC", value: d.ifsc },
    ],
  }
}

function ago(ms: number) {
  if (!ms) return "never"
  const s = (Date.now() - ms) / 1000
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}

export function BankSnapshot({ item, provider }: { item: Item; provider: string }) {
  const [more, setMore] = React.useState(false)
  const snap: Snap | null = React.useMemo(() => {
    const p = (k: string) => parse(wf(item, k))
    if (provider === "kotak" && wf(item, "kotakData")) return kotak(p("kotakData"))
    if (provider === "slice" && wf(item, "sliceData")) return slice(p("sliceData"))
    if (provider === "sbi" && wf(item, "sbiData")) return sbi(p("sbiData"))
    if (provider === "hdfc" && wf(item, "hdfcData")) return hdfc(p("hdfcData"))
    return null
  }, [item, provider])
  if (!snap) return null
  const shown = more ? snap.txns.slice(0, 300) : snap.txns.slice(0, 15)
  return (
    <section className="space-y-4 rounded-xl border bg-card p-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-heading font-semibold">{snap.name}</h3>
        <span className="flex items-center gap-1 text-xs text-muted-foreground" title={snap.syncedAt ? new Date(snap.syncedAt).toLocaleString() : ""}>
          <ClockI size={13} /> From your phone, {ago(snap.syncedAt)}
        </span>
      </div>
      {snap.balances.length > 0 && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {snap.balances.map((b, i) => (
            <div key={i} className="rounded-lg bg-muted/60 p-3">
              <div className="truncate text-xs text-muted-foreground">{b.label}</div>
              <div className="mt-0.5 font-heading text-lg font-semibold tabular-nums">{b.value}</div>
              {b.hint && <div className="truncate text-[11px] text-muted-foreground">{b.hint}</div>}
            </div>
          ))}
        </div>
      )}
      {(snap.extra ?? []).some((x) => x.value) && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
          {snap.extra!
            .filter((x) => x.value)
            .map((x) => (
              <React.Fragment key={x.label}>
                <dt className="text-muted-foreground">{x.label}</dt>
                <dd className="truncate font-mono text-xs leading-5">{x.value}</dd>
              </React.Fragment>
            ))}
        </dl>
      )}
      {snap.txns.length > 0 && (
        <div>
          <div className="mb-1 text-xs font-medium text-muted-foreground">Transactions</div>
          <ul className="divide-y">
            {shown.map((t) => (
              <li key={t.key} className="flex items-center gap-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="truncate">{t.party || "—"}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {t.when}
                    {t.via ? ` · ${t.via}` : ""}
                  </div>
                </div>
                <span className={cn("shrink-0 font-medium tabular-nums", t.amount > 0 ? "text-emerald-600 dark:text-emerald-400" : "")}>
                  {t.amount > 0 ? "+" : ""}
                  {inr(t.amount)}
                </span>
              </li>
            ))}
          </ul>
          {snap.txns.length > 15 && !more && (
            <button className="mt-2 text-sm text-primary hover:underline" onClick={() => setMore(true)}>
              Show {Math.min(snap.txns.length, 300) - 15} more
            </button>
          )}
        </div>
      )}
    </section>
  )
}
