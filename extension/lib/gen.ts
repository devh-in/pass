// The password generator, the same rules as the app's PwGenerator.kt.
export type GenOptions = {
  length: number
  upper: boolean
  lower: boolean
  digits: boolean
  symbols: boolean
  avoidAmbiguous: boolean
  minDigits: number
  minSymbols: number
  passphrase: boolean
  words: number
  separator: string
  capitalize: boolean
  withNumber: boolean
}

export const DEFAULT_GEN: GenOptions = {
  length: 20, upper: true, lower: true, digits: true, symbols: true, avoidAmbiguous: true, minDigits: 1, minSymbols: 1,
  passphrase: false, words: 5, separator: "-", capitalize: true, withNumber: true,
}

function rnd(n: number): number {
  const lim = Math.floor(0x100000000 / n) * n
  const a = new Uint32Array(1)
  for (;;) {
    crypto.getRandomValues(a)
    if (a[0] < lim) return a[0] % n
  }
}

export function generate(o: GenOptions): string {
  return o.passphrase ? phrase(o) : chars(o)
}

function chars(o: GenOptions): string {
  const amb = "Il1O0o"
  const set = (s: string) => (o.avoidAmbiguous ? [...s].filter((c) => !amb.includes(c)).join("") : s)
  const lower = set("abcdefghijklmnopqrstuvwxyz")
  const upper = set("ABCDEFGHIJKLMNOPQRSTUVWXYZ")
  const digits = o.avoidAmbiguous ? "23456789" : "0123456789"
  const symbols = "!@#$%^&*-_=+?"
  const need: string[] = []
  if (o.lower) need.push(lower)
  if (o.upper) need.push(upper)
  if (o.digits) for (let i = 0; i < Math.max(1, o.minDigits); i++) need.push(digits)
  if (o.symbols) for (let i = 0; i < Math.max(1, o.minSymbols); i++) need.push(symbols)
  const pool = (o.lower ? lower : "") + (o.upper ? upper : "") + (o.digits ? digits : "") + (o.symbols ? symbols : "") || lower
  const len = Math.max(o.length, need.length, 4)
  const out = need.map((s) => s[rnd(s.length)])
  while (out.length < len) out.push(pool[rnd(pool.length)])
  for (let i = out.length - 1; i > 0; i--) {
    const j = rnd(i + 1)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out.join("")
}

function phrase(o: GenOptions): string {
  const n = Math.min(20, Math.max(3, o.words))
  const words = Array.from({ length: n }, () => {
    const w = WORDS[rnd(WORDS.length)]
    return o.capitalize ? w[0].toUpperCase() + w.slice(1) : w
  })
  if (o.withNumber) {
    const i = rnd(words.length)
    words[i] += rnd(10)
  }
  return words.join(o.separator)
}

export type UserKind = "WORD" | "PLUS" | "CATCHALL" | "RANDOM"

export function username(kind: UserKind, email = "", domain = ""): string {
  const r = (n: number) => Array.from({ length: n }, () => "abcdefghijkmnpqrstuvwxyz23456789"[rnd(32)]).join("")
  switch (kind) {
    case "WORD":
      return WORDS[rnd(WORDS.length)] + String(rnd(10000)).padStart(4, "0")
    case "PLUS": {
      const e = email.trim()
      if (!e.includes("@")) return ""
      const [local, host] = [e.slice(0, e.indexOf("@")).split("+")[0], e.slice(e.indexOf("@") + 1)]
      return `${local}+${r(8)}@${host}`
    }
    case "CATCHALL": {
      const d = domain.trim().replace(/^@/, "")
      return d ? `${r(8)}@${d}` : ""
    }
    case "RANDOM":
      return r(12)
  }
}

export function entropy(p: string): number {
  if (!p) return 0
  let pool = 0
  if (/[a-z]/.test(p)) pool += 26
  if (/[A-Z]/.test(p)) pool += 26
  if (/\d/.test(p)) pool += 10
  if (/[^a-zA-Z0-9]/.test(p)) pool += 20
  const uniq = new Set(p).size / p.length
  return ((p.length * Math.log(Math.max(2, pool))) / Math.log(2)) * (0.5 + uniq / 2)
}

const COMMON = new Set(["password", "123456", "12345678", "qwerty", "abc123", "111111", "123123", "letmein", "welcome", "admin", "iloveyou",
  "monkey", "dragon", "football", "passw0rd", "password1", "1234567890", "000000", "sunshine", "princess", "india123"])

/** 0..4 */
export function strength(p: string): number {
  if (COMMON.has(p.toLowerCase()) || p.length < 6) return 0
  const e = entropy(p)
  return e < 28 ? 0 : e < 45 ? 1 : e < 64 ? 2 : e < 90 ? 3 : 4
}

const WORDS = ("acid acorn actor adapt adobe agent alarm album alert alien alloy amber angle ankle apple apron arena argue " +
  "armor arrow aspen atlas attic audio aunt award bacon badge bagel baker bamboo banjo barge baron basil batch beach beard " +
  "bench berry bison blade blaze blend bliss bloom board bonus boost brass brave bread brick bride brook brush bucket buddy " +
  "bugle cabin cable cacao camel canal candy canoe cargo carol cedar chalk charm chess chief chili choir cider cinema civic " +
  "clamp cliff cloak clock cloud coach cobra cocoa comet coral couch crane crisp crown crumb cubic curry cycle daisy dance " +
  "delta denim depot diary disco dodge dough draft drama dream drift drum dune eagle easel ebony echo elbow elder ember " +
  "emoji envoy epoch equip fable fairy falcon fancy feast fern ferry fiber field flame flash fleet flint flora flute focus " +
  "forge frost fudge fungi gala gecko genie ghost giant ginger glade glide globe glove gnome grape gravy guava guild habit " +
  "harbor hazel hedge heron hippo honey hotel husky icon igloo inbox index ivory jazz jelly jewel jolly judge juice jumbo " +
  "kayak kebab kettle kiosk koala label lager lemon lilac linen llama lobby lotus lunar lyric magic mango maple marsh medal " +
  "melon metro mint mocha molar motel mural nacho navel nectar ninja noble novel nylon oasis ocean olive omega onion opera " +
  "orbit otter oxide paddle panda parka pasta pearl pecan penny pepper piano pilot pixel pizza plaza plume polar poppy " +
  "prism pulse quail quartz quest quill radar radio raven relic rhino ridge rival robin rocket rumba sable salsa satin " +
  "sauna scout shark shelf siren sitar skate slate sloth solar sonic spice squid stamp storm sugar sushi swamp syrup tango " +
  "tapir tempo thorn tiger toast topaz torch tulip tundra turbo twist ultra umbra unity vapor velvet venom vigor viola " +
  "vivid vocal waffle walnut whale wheat widow willow wizard yacht yodel yogurt zebra zesty zinc zippy").split(" ")
