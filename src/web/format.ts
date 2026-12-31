const DAY = 24 * 3600 * 1000
const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
const fmt = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("fr-FR", options)

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("fr-FR")} ${n > 1 ? many : one}`
export const time = (d: Date) => fmt({ hour: "2-digit", minute: "2-digit" }).format(d)
export const date = (d: Date) =>
  fmt({ day: "numeric", month: "long", ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) }).format(d)

/** "hier", "lundi", "le 22 décembre" */
export const dayName = (d: Date): string => {
  const days = Math.round((day(new Date()) - day(d)) / DAY)
  if (days <= 0) return "aujourd'hui"
  if (days === 1) return "hier"
  if (days < 7) return fmt({ weekday: "long" }).format(d)
  return `le ${date(d)}`
}
/** "à l'instant", "il y a 6 min", "aujourd'hui à 14:32", "hier", "le 22 décembre" */
export const ago = (d: Date): string => {
  const minutes = Math.floor((Date.now() - d.getTime()) / 60_000)
  if (minutes < 1) return "à l'instant"
  if (minutes < 60) return `il y a ${minutes} min`
  if (day(d) === day(new Date())) return `aujourd'hui à ${time(d)}`
  return dayName(d)
}
export const moment = (d: Date) => {
  const text = `${dayName(d).replace(/^le /, "")}, ${time(d)}`
  return text[0]!.toUpperCase() + text.slice(1)
}
export const daysLeft = (d: Date, total: number) => Math.max(0, total - Math.floor((Date.now() - d.getTime()) / DAY))
export const size = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} Ko` : `${(bytes / 1024 / 1024).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Mo`
export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** crypto.randomUUID, which browsers keep for HTTPS pages and localhost. */
export const uuid = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
