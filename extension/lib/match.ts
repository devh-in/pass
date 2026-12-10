// Which logins belong to a page, the way the app (and Bitwarden) match URIs.
import { hostOf, kindOf, type Item, type UriMatch } from "./model"

const TWO_PART_TLDS = new Set(["co.in", "co.uk", "com.au", "co.jp", "com.br", "co.nz", "org.in", "net.in", "gov.in", "ac.in", "org.uk", "com.sg"])

/** The registrable domain ("accounts.google.com" → "google.com"), good enough without a PSL. */
export function baseDomain(host: string): string {
  const parts = host.split(".")
  if (parts.length <= 2 || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return host
  const last2 = parts.slice(-2).join(".")
  return TWO_PART_TLDS.has(last2) ? parts.slice(-3).join(".") : last2
}

function hostPort(u: string): string {
  try {
    return new URL(u.includes("://") ? u : `https://${u}`).host.toLowerCase().replace(/^www\./, "")
  } catch {
    return ""
  }
}

export function uriMatches(uri: string, mode: UriMatch, pageUrl: string, def: UriMatch = "DOMAIN"): boolean {
  const m = mode === "DEFAULT" ? def : mode
  if (!uri.trim() || uri.startsWith("androidapp://")) return false
  const page = pageUrl.toLowerCase()
  switch (m) {
    case "NEVER":
      return false
    case "EXACT":
      return page === uri.trim().toLowerCase()
    case "STARTS_WITH":
      return page.startsWith(uri.trim().toLowerCase())
    case "REGEX":
      try {
        return new RegExp(uri, "i").test(pageUrl)
      } catch {
        return false
      }
    case "HOST":
      return hostPort(uri) === hostPort(pageUrl)
    default: {
      const a = hostOf(uri)
      const b = hostOf(pageUrl)
      return !!a && !!b && baseDomain(a) === baseDomain(b)
    }
  }
}

export function itemMatches(i: Item, pageUrl: string, def: UriMatch = "DOMAIN"): boolean {
  if (i.deletedAt) return false
  if (kindOf(i) !== "LOGIN") return false
  return (i.uris ?? []).some((u) => uriMatches(u, i.uriMatch?.[u] ?? "DEFAULT", pageUrl, def))
}

/** Logins for a page, the most recently used first. */
export function loginsFor(items: Iterable<Item>, pageUrl: string, def: UriMatch = "DOMAIN"): Item[] {
  if (!/^https?:/i.test(pageUrl)) return []
  const out: Item[] = []
  for (const i of items) if (itemMatches(i, pageUrl, def)) out.push(i)
  return out.sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0) || (a.title ?? "").localeCompare(b.title ?? ""))
}

/** Whether a page at host may use rpId (WebAuthn: the host itself, or a parent that is not a public suffix). */
export function rpIdAllowed(rpId: string, host: string): boolean {
  const r = rpId.toLowerCase()
  const h = host.toLowerCase()
  if (!r) return false
  if (h === r) return true
  return h.endsWith("." + r) && r.split(".").length >= baseDomain(h).split(".").length
}
