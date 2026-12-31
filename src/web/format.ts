import { lang, LOCALE, t } from "./i18n.ts"

const DAY = 24 * 3600 * 1000
const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
const fmt = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LOCALE, options)

export const time = (d: Date) => fmt({ hour: "2-digit", minute: "2-digit" }).format(d)
export const date = (d: Date) =>
  fmt({ day: "numeric", month: "long", ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) }).format(d)

/** "yesterday", "Monday", "December 22" */
export const dayName = (d: Date): string => {
  const days = Math.round((day(new Date()) - day(d)) / DAY)
  if (days <= 0) return t("today")
  if (days === 1) return t("yesterday")
  return days < 7 ? fmt({ weekday: "long" }).format(d) : date(d)
}
/** "just now", "6 min ago", "today at 14:32", "yesterday", "December 22" */
export const ago = (d: Date): string => {
  const minutes = Math.floor((Date.now() - d.getTime()) / 60_000)
  if (minutes < 1) return t("just now")
  if (minutes < 60) return t("{n} min ago", { n: minutes })
  if (day(d) === day(new Date())) return t("today at {time}", { time: time(d) })
  const name = dayName(d)
  // French puts an article before a date, and none before a weekday.
  return lang === "fr" && name === date(d) ? `le ${name}` : name
}
/** "yesterday, 14:32", to use inside a sentence. */
export const instant = (d: Date) => `${dayName(d)}, ${time(d)}`
export const moment = (d: Date) => capital(instant(d))
export const daysLeft = (d: Date, total: number) => Math.max(0, total - Math.floor((Date.now() - d.getTime()) / DAY))
export const size = (bytes: number) =>
  bytes < 1024 * 1024
    ? t("{n} KB", { n: Math.max(1, Math.round(bytes / 1024)) })
    : t("{n} MB", { n: (bytes / 1024 / 1024).toLocaleString(LOCALE, { maximumFractionDigits: 1 }) })
export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** crypto.randomUUID, which browsers keep for HTTPS pages and localhost. */
export const uuid = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
