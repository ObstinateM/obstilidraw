import { Fragment, createElement, type ReactNode } from "react"
import { NAMES, SERVER } from "../shared/messages.ts"
import { FRENCH } from "./french.ts"

/**
 * The code is written in English, and `french.ts` holds the French of every
 * sentence: a missing one is a type error. The language is read once, when the
 * page loads, so a text may be translated anywhere, even in a constant.
 */
export type Lang = "en" | "fr"
type Key = keyof typeof FRENCH
type Names<K extends string> = K extends `${string}{${infer Name}}${infer Rest}` ? Name | Names<Rest> : never
type Values<K extends string, A> = [Names<K>] extends [never] ? [] : [values: { readonly [N in Names<K>]: A }]

const STORED = "obstilidraw-lang"
const isLang = (value: string | null | undefined): value is Lang => value === "en" || value === "fr"
const choose = (): Lang => {
  // The unit tests have no page.
  if (typeof document === "undefined") return "en"
  const stored = localStorage.getItem(STORED)
  return isLang(stored) ? stored : navigator.languages.map((l) => l.slice(0, 2).toLowerCase()).find(isLang) ?? "en"
}
export const lang: Lang = choose()
/** Each one in its own words, for whoever looks for it. */
export const LANGUAGES: Record<Lang, string> = { en: "English", fr: "Français" }
export const otherLang: Lang = lang === "en" ? "fr" : "en"
if (typeof document !== "undefined") document.documentElement.lang = lang

/** The translation of the editor itself. */
export const EDITOR_LANG = lang === "fr" ? "fr-FR" : "en"

/** For dates and numbers: the country of the browser when it speaks the same language. */
export const LOCALE = (typeof document === "undefined" ? undefined : navigator.languages.find((l) => l.toLowerCase().startsWith(lang))) ?? lang

/** Edits not sent yet are kept on the device, so loading the page again loses nothing. */
export const setLang = (next: Lang) => {
  localStorage.setItem(STORED, next)
  window.location.reload()
}

const PLACE = /\{(\w+)\}/g
/** French shortens "de" before a vowel: "Espace de {name}" gives "Espace d'Alice". No English text holds "de {". */
const shorten = (text: string, values: Readonly<Record<string, string | number>>) =>
  text.replace(/\bde \{(\w+)\}/g, (all, name: string) => (/^[aeiouy]/i.test(String(values[name] ?? "").normalize("NFD")) ? `d'{${name}}` : all))
const fill = (text: string, values: Readonly<Record<string, string | number>>) =>
  shorten(text, values).replace(PLACE, (_, name: string) => String(values[name] ?? ""))
/** French puts a space before these signs, and that space never ends a line. */
const glue = (text: string) => text.replace(/\u00ab /g, "\u00ab\u00a0").replace(/ (?=[\u00bb:;?!])/g, "\u00a0")
const say = (key: Key) => (lang === "fr" ? glue(FRENCH[key]) : key)

/** `t("Move {title}", { title })` */
export const t = <K extends Key>(key: K, ...[values]: Values<K, string | number>): string => fill(say(key), values ?? {})

/** The same with elements in the holes: `rich("You are following {name}", { name: <strong>Bob</strong> })` */
export const rich = <K extends Key>(key: K, ...[values]: Values<K, ReactNode>): ReactNode =>
  say(key).split(PLACE).map((part, i) =>
    createElement(Fragment, { key: i }, i % 2 === 0 ? part : (values as Readonly<Record<string, ReactNode>> | undefined)?.[part]))

/** `plural(3, "{n} drawing", "{n} drawings")`. French counts zero as one. */
export const plural = (n: number, one: Key, many: Key, values: Readonly<Record<string, string | number>> = {}): string =>
  fill(say(n === 1 || (n < 1 && lang === "fr") ? one : many), { ...values, n: n.toLocaleString(LOCALE) })

export const quoted = (title: string) => t("“{title}”", { title })

const PATTERNS = Object.entries(SERVER).filter(([key]) => key.includes("{")).map(([key, french]) => ({
  french,
  names: Array.from(key.matchAll(PLACE), (m) => m[1]!),
  pattern: new RegExp(`^${key.split(PLACE).map((part, i) => (i % 2 === 0 ? part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : "(.+)")).join("")}$`, "s")
}))
/** The name of a collection or of a person, when the server chose it: "Drafts", "Deleted account". */
export const named = (name: string): string => (lang === "fr" ? (NAMES as Readonly<Record<string, string>>)[name] ?? name : name)

/** What the server says, which is always in English, in the language of the page. Unknown sentences stay as they are. */
export const heard = (text: string): string => {
  if (lang === "en") return text
  const whole = (SERVER as Readonly<Record<string, string>>)[text]
  if (whole !== undefined) return glue(whole)
  for (const { french, names, pattern } of PATTERNS) {
    const found = pattern.exec(text)
    if (found !== null) return fill(glue(french), Object.fromEntries(names.map((name, i): [string, string] => [name, heard(found[i + 1]!)])))
  }
  return text
}
