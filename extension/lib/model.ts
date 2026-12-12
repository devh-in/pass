// The item shapes the app stores (dev.sexywallet.pw.PwItem, dev.sexywallet.data.WalletItem).
export type Kind = "LOGIN" | "NOTE" | "CARD" | "IDENTITY" | "SSH" | "UPI" | "BANK" | "ID"

export type Field = { name: string; value: string; hidden?: boolean }
export type Passkey = {
  credentialId: string
  rpId: string
  userHandle?: string
  userName?: string
  userDisplayName?: string
  privateKey: string
  counter?: number
  created?: number
  lastUsed?: number
}
export type UriMatch = "DEFAULT" | "DOMAIN" | "HOST" | "STARTS_WITH" | "EXACT" | "REGEX" | "NEVER"
export type History = { password: string; changed: number }
export type WalletItem = { id: string; type: "UPI" | "CARD" | "BANK" | "ID"; title: string; fields?: Record<string, string>; theme?: number; createdAt?: number }

export type Item = {
  id: string
  kind?: Kind
  title?: string
  username?: string
  password?: string
  uris?: string[]
  totp?: string
  notes?: string
  fields?: Field[]
  passkeys?: Passkey[]
  favorite?: boolean
  folder?: string
  created?: number
  updated?: number
  lastUsed?: number
  card?: Record<string, string>
  deletedAt?: number
  reprompt?: boolean
  wallet?: WalletItem
  uriMatch?: Record<string, UriMatch>
  history?: History[]
  passwordChanged?: number
  /** Set on items of a shared collection (Pass for teams): the account's role there. Never stored. */
  sharedRole?: string
}

export type Meta = { folders?: string[]; walletOrder?: string[] }

export const kindOf = (i: Item): Kind => i.kind ?? "LOGIN"
export const wf = (i: Item, k: string) => i.wallet?.fields?.[k] ?? ""

export function hostOf(uri: string): string {
  const u = uri.trim()
  if (!u) return ""
  if (u.startsWith("androidapp://")) return u.slice(13).split("/")[0].toLowerCase()
  const noScheme = u.includes("://") ? u.split("://")[1] : u
  return noScheme.split(/[/?#]/)[0].split("@").pop()!.split(":")[0].toLowerCase().replace(/^(www|m)\./, "")
}

export const isApp = (uri: string) => uri.startsWith("androidapp://")

const last4 = (s: string) => {
  const d = s.replace(/\s/g, "")
  return d ? `•••• ${d.slice(-4)}` : ""
}

export function subtitle(i: Item): string {
  const w = i.wallet
  switch (kindOf(i)) {
    case "LOGIN":
      return i.username || (i.uris ?? []).map(hostOf).find(Boolean) || ""
    case "CARD":
      return w ? [wf(i, "kind"), last4(wf(i, "number")), wf(i, "bank")].filter(Boolean).join(" · ") : last4(i.card?.number ?? "")
    case "UPI":
      return [wf(i, "upi"), wf(i, "bank")].filter(Boolean).join(" · ")
    case "BANK":
      return [wf(i, "bank"), last4(wf(i, "account"))].filter(Boolean).join(" · ")
    case "ID":
      return [wf(i, "docType"), last4(wf(i, "number"))].filter(Boolean).join(" · ")
    case "NOTE":
      return (i.notes ?? "").split("\n").find((l) => l.trim()) ?? "Secure note"
    case "IDENTITY":
      return i.fields?.find((f) => f.name.toLowerCase() === "email")?.value ?? i.username ?? ""
    case "SSH":
      return i.fields?.find((f) => f.name === "Fingerprint")?.value ?? ""
  }
}

/** Wallet fields the app marks sensitive (shown masked until revealed). */
export const SENSITIVE = new Set(["number", "cvv", "pin", "upiPin", "account", "customerId", "netPass"])

/** The labels the app uses for wallet fields. */
export const LABELS: Record<string, string> = {
  upi: "UPI ID", name: "Name", bank: "Bank", phone: "Linked mobile", upiPin: "UPI PIN", note: "Notes",
  kind: "Card type", number: "Number", holder: "Holder", expiry: "Expiry", cvv: "CVV", pin: "ATM PIN",
  account: "Account number", ifsc: "IFSC", accType: "Account type", branch: "Branch", customerId: "Customer ID",
  docType: "Document", fatherName: "Father's name", dob: "Date of birth", gender: "Gender", address: "Address",
  issued: "Issued on", extra: "Linked mobile / email", localName: "Name (local)", localAddress: "Address (local)",
  netUser: "NetBanking user", netPass: "NetBanking password", mailbox: "Alerts mailbox",
}

/** Wallet fields that are app state, not things to show. */
export function shownWalletField(k: string): boolean {
  if (k.startsWith("_") || k === "provider" || k === "photo" || k === "photoHistory") return false
  if (/^(kotak|slice|sbi|hdfc|pp|uidai|qr|mailFrom)/.test(k)) return false
  if (k.endsWith("Data")) return false
  return true
}

export function inr(paise: number | null | undefined): string {
  if (paise === null || paise === undefined || Number.isNaN(paise)) return "—"
  return (paise / 100).toLocaleString("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 })
}
