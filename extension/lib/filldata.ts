// What to put into a page for an item: the card and identity fields under common names.
import { kindOf, wf, type Item } from "./model"

export function cardOf(i: Item): Record<string, string> {
  const c = i.card ?? {}
  const number = (wf(i, "number") || c.number || "").replace(/\s/g, "")
  let expMonth = c.expMonth ?? ""
  let expYear = c.expYear ?? ""
  const exp = wf(i, "expiry")
  if (exp) {
    const m = exp.match(/(\d{1,2})\s*[/-]\s*(\d{2,4})/)
    if (m) {
      expMonth = m[1]
      expYear = m[2]
    }
  }
  if (expYear.length === 2) expYear = "20" + expYear
  return {
    number,
    holder: wf(i, "holder") || c.holder || "",
    expMonth: expMonth.padStart(2, "0"),
    expYear,
    cvv: wf(i, "cvv") || c.code || "",
    brand: wf(i, "kind") || c.brand || "",
  }
}

export function identityOf(i: Item): Record<string, string> {
  const out: Record<string, string> = {}
  const put = (k: string, v?: string) => {
    if (v && !out[k]) out[k] = v
  }
  for (const f of i.fields ?? []) {
    const n = f.name.toLowerCase().replace(/[^a-z]/g, "")
    if (/^(fullname|name)$/.test(n)) put("name", f.value)
    else if (/first|given/.test(n)) put("firstName", f.value)
    else if (/last|family|surname/.test(n)) put("lastName", f.value)
    else if (/middle/.test(n)) put("middleName", f.value)
    else if (/email/.test(n)) put("email", f.value)
    else if (/phone|mobile|tel/.test(n)) put("phone", f.value)
    else if (/address(line)?1|street|^address$/.test(n)) put("address1", f.value)
    else if (/address(line)?2/.test(n)) put("address2", f.value)
    else if (/city|town/.test(n)) put("city", f.value)
    else if (/state|province|region/.test(n)) put("state", f.value)
    else if (/zip|postal|postcode|pin(code)?$/.test(n)) put("zip", f.value)
    else if (/country/.test(n)) put("country", f.value)
    else if (/company|organi/.test(n)) put("company", f.value)
    else if (/user/.test(n)) put("username", f.value)
  }
  if (kindOf(i) === "ID" || i.wallet) {
    put("name", wf(i, "name"))
    put("address1", wf(i, "address"))
    put("phone", wf(i, "phone"))
  }
  put("name", [out.firstName, out.middleName, out.lastName].filter(Boolean).join(" "))
  if (out.name && !out.firstName) {
    const p = out.name.split(/\s+/)
    put("firstName", p[0])
    if (p.length > 1) put("lastName", p.slice(1).join(" "))
  }
  put("username", i.username)
  return out
}
