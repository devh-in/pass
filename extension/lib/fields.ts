// Finding the fields a page wants filled, roughly the way Bitwarden's collection does it.
import type { MenuKind } from "./msg"

export type Input = HTMLInputElement

const TEXTUAL = new Set(["text", "email", "tel", "url", "search", "number", ""])

export function visible(el: Element): boolean {
  const e = el as HTMLElement
  if (!e.isConnected || (e as Input).type === "hidden" || e.hidden) return false
  const r = e.getBoundingClientRect()
  if (r.width < 8 || r.height < 8) return false
  const cs = getComputedStyle(e)
  return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.05
}

const attrs = (el: Element) =>
  ["name", "id", "placeholder", "aria-label", "autocomplete", "data-testid", "class"]
    .map((a) => el.getAttribute(a) ?? "")
    .join(" ")
    .toLowerCase() +
  " " +
  labelOf(el).toLowerCase()

function labelOf(el: Element): string {
  const id = el.getAttribute("id")
  if (id) {
    const l = el.ownerDocument.querySelector(`label[for="${CSS.escape(id)}"]`)
    if (l) return l.textContent ?? ""
  }
  return el.closest("label")?.textContent ?? ""
}

const ac = (el: Element) => (el.getAttribute("autocomplete") ?? "").toLowerCase()

export const isPassword = (el: Element): boolean =>
  el instanceof HTMLInputElement && (el.type === "password" || (el.dataset.devhPassWasPassword === "1"))

export function isTextual(el: Element): boolean {
  return el instanceof HTMLInputElement && TEXTUAL.has(el.type) && !el.readOnly && !el.disabled
}

const OTP = /\b(otp|totp|2fa|mfa|one.?time|verification.?code|verify.?code|auth.?code|security.?code|authenticator|2.?step|two.?factor|token|passcode|pin.?code)\b|otp|totp/
const USER = /user|e-?mail|login|account|phone|mobile|identifier|signin|handle/
const CARD = /card.?number|cc.?num|cardnum|ccnumber|credit.?card|card.?no|cvv|cvc|csc|security.?code|expir|exp.?(date|month|year)|card.?holder|name.?on.?card/
const IDENT = new Set(["name", "given-name", "additional-name", "family-name", "email", "tel", "tel-national", "street-address", "address-line1",
  "address-line2", "address-level1", "address-level2", "postal-code", "country", "country-name", "organization"])

export function isTotp(el: Element): boolean {
  if (!isTextual(el) && !(el instanceof HTMLInputElement && el.type === "password" && el.maxLength > 0 && el.maxLength <= 8)) return false
  if (ac(el) === "one-time-code") return true
  const a = attrs(el)
  return OTP.test(a) && !/user|e-?mail|phone|mobile/.test(a.replace(/one.?time/, ""))
}

export function isCard(el: Element): boolean {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) return false
  return ac(el).startsWith("cc-") || CARD.test(attrs(el))
}

export function scopeOf(el: Element): ParentNode {
  return el.closest("form") ?? el.getRootNode() as ParentNode ?? el.ownerDocument
}

export function passwordsIn(root: ParentNode): Input[] {
  return [...root.querySelectorAll("input")].filter((i) => isPassword(i) && visible(i)) as Input[]
}

/** The username field for a password field: the textual input just before it. */
export function usernameFor(pw: Input | null, root: ParentNode): Input | null {
  const all = [...root.querySelectorAll("input")].filter((i) => visible(i)) as Input[]
  const byAc = all.find((i) => /username|email/.test(ac(i)) && isTextual(i))
  if (byAc) return byAc
  if (pw) {
    const at = all.indexOf(pw)
    for (let k = at - 1; k >= 0; k--) {
      if (isTextual(all[k]) && !isTotp(all[k]) && !isCard(all[k])) return all[k]
      if (isPassword(all[k])) break
    }
  }
  const named = all.find((i) => isTextual(i) && USER.test(attrs(i)) && !isTotp(i))
  return named ?? null
}

/** What menu a focused field gets, if any. */
export function kindFor(el: Element): MenuKind | null {
  if (!(el instanceof HTMLInputElement) || el.disabled || el.readOnly) return null
  if (isCard(el)) return "card"
  if (isTotp(el)) return "totp"
  const root = scopeOf(el)
  if (isPassword(el)) {
    const pws = passwordsIn(root)
    const a = attrs(el)
    if (ac(el) === "new-password" || pws.length >= 2 || /new|confirm|create|register|signup|sign.?up/.test(a)) return "newpw"
    return "login"
  }
  if (!isTextual(el)) return null
  const pws = passwordsIn(root)
  if (pws.length && usernameFor(pws[0], root) === el) return "login"
  if (/username|webauthn/.test(ac(el))) return "login"
  if (!pws.length && USER.test(attrs(el)) && el.closest("form") && [...el.closest("form")!.querySelectorAll("input")].filter((i) => visible(i) && isTextual(i)).length === 1)
    return "login"
  if (IDENT.has(ac(el).split(" ").pop() ?? "")) return "identity"
  return null
}

/** The 4–8 one-character boxes some sites use for codes. */
export function digitBoxes(near: Element): Input[] | null {
  const root = scopeOf(near)
  const boxes = [...root.querySelectorAll("input")].filter((i) => visible(i) && (i as Input).maxLength === 1) as Input[]
  return boxes.length >= 4 && boxes.length <= 8 ? boxes : null
}

export function identityTarget(el: Element): string | null {
  const a = ac(el).split(" ").pop() ?? ""
  const map: Record<string, string> = {
    name: "name", "given-name": "firstName", "additional-name": "middleName", "family-name": "lastName", email: "email", tel: "phone",
    "tel-national": "phone", "street-address": "address1", "address-line1": "address1", "address-line2": "address2", "address-level2": "city",
    "address-level1": "state", "postal-code": "zip", country: "country", "country-name": "country", organization: "company", username: "username",
  }
  if (map[a]) return map[a]
  const t = attrs(el)
  if (/first.?name|fname|given/.test(t)) return "firstName"
  if (/last.?name|lname|surname|family/.test(t)) return "lastName"
  if (/full.?name|^name|your.?name/.test(t)) return "name"
  if (/e-?mail/.test(t)) return "email"
  if (/phone|mobile|tel/.test(t)) return "phone"
  if (/address.?(line)?.?2|apt|suite/.test(t)) return "address2"
  if (/address|street/.test(t)) return "address1"
  if (/city|town/.test(t)) return "city"
  if (/state|province|region/.test(t)) return "state"
  if (/zip|postal|pin.?code/.test(t)) return "zip"
  if (/country/.test(t)) return "country"
  if (/company|organi[sz]ation/.test(t)) return "company"
  return null
}

export function cardTarget(el: Element): string | null {
  const a = ac(el)
  const map: Record<string, string> = { "cc-number": "number", "cc-name": "holder", "cc-exp": "exp", "cc-exp-month": "expMonth", "cc-exp-year": "expYear", "cc-csc": "cvv", "cc-type": "brand" }
  if (map[a]) return map[a]
  const t = attrs(el)
  if (/cvv|cvc|csc|security.?code/.test(t)) return "cvv"
  if (/holder|name.?on|cc.?name|card.?name/.test(t)) return "holder"
  if (/exp.*(month|mm)\b|month/.test(t)) return "expMonth"
  if (/exp.*(year|yy)|year/.test(t)) return "expYear"
  if (/expir|exp.?date|mm.?\/?.?yy/.test(t)) return "exp"
  if (/number|num|card.?no|ccnum/.test(t)) return "number"
  return null
}
