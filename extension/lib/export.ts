// Export as Bitwarden's unencrypted JSON, the same file SexyWallet writes: Bitwarden, SexyWallet and most password
// managers read it. Wallet entries (UPI, banks, IDs) become secure notes with their details as fields; cards keep
// the card fields.
import type { Item } from "./model"

const BW_MATCH = ["DOMAIN", "HOST", "STARTS_WITH", "EXACT", "REGEX", "NEVER"]

const iso = (t?: number) => new Date(t || Date.now()).toISOString()

/** Field labels for wallet entries, by key; anything else keeps its key. Sensitive ones export as hidden. */
const LABEL: Record<string, string> = {
  holder: "Name on card", number: "Number", cvv: "CVV", expiry: "Expiry", bank: "Bank", vpa: "UPI ID", upiPin: "UPI PIN",
  pin: "PIN", account: "Account number", ifsc: "IFSC", customerId: "Customer ID", netUser: "Net banking user", netPass: "Net banking password",
  name: "Name", idNumber: "ID number", dob: "Date of birth", phone: "Phone", email: "Email",
}
const HIDDEN = new Set(["number", "cvv", "pin", "upiPin", "account", "customerId", "netPass"])

function walletFields(i: Item, skip: Set<string>) {
  const f = i.wallet?.fields ?? {}
  return Object.entries(f)
    .filter(([k, v]) => !skip.has(k) && v && !k.startsWith("_"))
    .map(([k, v]) => ({ name: LABEL[k] ?? k, value: v, type: HIDDEN.has(k) ? 1 : 0 }))
}

function bwType(i: Item): number {
  switch (i.wallet?.type === "CARD" ? "CARD" : (i.kind ?? "LOGIN")) {
    case "LOGIN":
      return 1
    case "CARD":
      return 3
    case "IDENTITY":
      return 4
    case "SSH":
      return 5
    default:
      return 2
  }
}

const field = (i: Item, name: string) => i.fields?.find((f) => f.name === name)?.value ?? ""

export function toBitwardenJson(items: Item[]): string {
  const live = items.filter((i) => !i.deletedAt)
  const folders = new Map<string, string>()
  for (const i of live) if (i.folder && !folders.has(i.folder)) folders.set(i.folder, crypto.randomUUID())
  const out = live.map((i) => {
    const type = bwType(i)
    const w = i.wallet
    const wf = (k: string) => w?.fields?.[k] ?? ""
    const extra =
      w?.type === "CARD" ? walletFields(i, new Set(["holder", "number", "cvv", "expiry", "note"])) : w ? walletFields(i, new Set(["note"])) : []
    const o: Record<string, unknown> = {
      id: i.id,
      folderId: i.folder ? folders.get(i.folder) : null,
      type,
      name: i.title || w?.title || "",
      notes: i.notes || wf("note") || null,
      favorite: !!i.favorite,
      reprompt: i.reprompt ? 1 : 0,
      creationDate: iso(i.created),
      revisionDate: iso(i.updated),
      fields: [...extra, ...(i.fields ?? []).map((f) => ({ name: f.name, value: f.value, type: f.hidden ? 1 : 0 }))],
      passwordHistory: (i.history ?? []).map((h) => ({ lastUsedDate: iso(h.changed), password: h.password })),
    }
    if (type === 1)
      o.login = {
        username: i.username ?? "",
        password: i.password ?? "",
        totp: i.totp || null,
        uris: (i.uris ?? []).map((u) => {
          const m = BW_MATCH.indexOf(i.uriMatch?.[u] ?? "")
          return { match: m >= 0 ? m : null, uri: u }
        }),
        fido2Credentials: (i.passkeys ?? []).map((p) => ({
          credentialId: "b64." + p.credentialId,
          keyType: "public-key",
          keyAlgorithm: "ECDSA",
          keyCurve: "P-256",
          keyValue: p.privateKey,
          rpId: p.rpId,
          userHandle: p.userHandle ?? "",
          userName: p.userName ?? "",
          counter: String(p.counter ?? 0),
          rpName: p.rpId,
          userDisplayName: p.userDisplayName ?? "",
          discoverable: "true",
          creationDate: iso(p.created),
        })),
      }
    else if (type === 3) {
      const c = i.card ?? {}
      const exp = wf("expiry")
      const y = exp.split("/")[1] ?? ""
      o.card = w
        ? { cardholderName: wf("holder"), brand: wf("bank"), number: wf("number").replace(/\D/g, ""), expMonth: exp.split("/")[0] ?? "", expYear: y.length === 2 ? "20" + y : y, code: wf("cvv") }
        : { cardholderName: c.holder ?? "", brand: c.brand ?? "", number: c.number ?? "", expMonth: c.expMonth ?? "", expYear: c.expYear ?? "", code: c.code ?? "" }
    } else if (type === 4) o.identity = { firstName: field(i, "Name"), email: field(i, "Email"), phone: field(i, "Phone"), username: i.username ?? "" }
    else if (type === 5) o.sshKey = { privateKey: field(i, "Private key"), publicKey: field(i, "Public key"), keyFingerprint: field(i, "Fingerprint") }
    else o.secureNote = { type: 0 }
    return o
  })
  return JSON.stringify({ encrypted: false, folders: [...folders].map(([name, id]) => ({ id, name })), items: out }, null, 2)
}

/** Saves [text] as a file from a page (popup or site). */
export function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }))
  const a = document.createElement("a")
  a.href = url
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export const exportName = () => `devh-pass-export-${new Date().toISOString().slice(0, 10)}.json`
