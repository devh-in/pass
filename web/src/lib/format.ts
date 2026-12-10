export function formatTime(t: string | number | undefined | null): string {
  if (t === undefined || t === null || t === "") return ""
  const d = new Date(t)
  if (Number.isNaN(d.getTime())) return String(t)
  return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
}

/** "Thu 4 Dec, 15:00" in local time, with the year when not this year. */
export function formatWhen(t: string | Date): string {
  const d = new Date(t)
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: sameYear ? undefined : "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

/** Start time text for invitation emails, with the time zone. */
export function whenText(d: Date): string {
  return d.toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  })
}

export function relDay(t: string): string {
  const d = new Date(t)
  const today = new Date()
  const diff = Math.round((new Date(d.toDateString()).getTime() - new Date(today.toDateString()).getTime()) / 86400000)
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
  if (diff === 0) return `Today, ${time}`
  if (diff === 1) return `Tomorrow, ${time}`
  return formatWhen(t)
}

export function formatPin(c: string) {
  return c.length === 8 ? `${c.slice(0, 4)} ${c.slice(4)}` : c
}
