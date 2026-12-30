import type { Element } from "./Domain.ts"

/** Lower case, no accents: what both sides of a search are compared with. */
export const fold = (text: string): string =>
  text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase()

/**
 * The rule Excalidraw itself uses: the higher version wins and, when two people
 * edited the same version, the lower nonce wins. Every client and the server
 * reach the same answer whatever the order of arrival.
 */
export const wins = (incoming: Element, current: Element | undefined): boolean =>
  current === undefined ||
  incoming.version > current.version ||
  (incoming.version === current.version && incoming.versionNonce < current.versionNonce)

const indexOf = (e: Element): string => (typeof e["index"] === "string" ? e["index"] : "")

/** Drawing order: the fractional index first, the id to break ties. */
export const byIndex = (a: Element, b: Element): number => {
  const x = indexOf(a)
  const y = indexOf(b)
  if (x === y) return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  if (x === "") return -1
  if (y === "") return 1
  return x < y ? -1 : 1
}

/** Merges `incoming` in `current` and returns the elements that were accepted. */
export const mergeInto = (current: Map<string, Element>, incoming: ReadonlyArray<Element>): Array<Element> => {
  const accepted: Array<Element> = []
  for (const e of incoming) {
    if (wins(e, current.get(e.id))) {
      current.set(e.id, e)
      accepted.push(e)
    }
  }
  return accepted
}

export const alive = (elements: Iterable<Element>): Array<Element> => {
  const out: Array<Element> = []
  for (const e of elements) if (!e.isDeleted) out.push(e)
  return out
}

export const textOf = (e: Element): string => {
  const t = e.type === "text" ? (e["originalText"] ?? e["text"]) : e.type === "frame" ? e["name"] : null
  return typeof t === "string" ? t : ""
}

export const searchText = (elements: ReadonlyArray<Element>): string =>
  fold(elements.filter((e) => !e.isDeleted).map(textOf).filter((t) => t !== "").join("\n"))

export interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

const pointsOf = (e: Element): ReadonlyArray<readonly [number, number]> =>
  Array.isArray(e["points"]) ? (e["points"] as ReadonlyArray<readonly [number, number]>) : []

export const boxOf = (e: Element): Box => {
  let x0 = e.x
  let y0 = e.y
  let x1 = e.x + e.width
  let y1 = e.y + e.height
  const pts = pointsOf(e)
  if (pts.length > 0) {
    x0 = Math.min(...pts.map((p) => e.x + p[0]))
    x1 = Math.max(...pts.map((p) => e.x + p[0]))
    y0 = Math.min(...pts.map((p) => e.y + p[1]))
    y1 = Math.max(...pts.map((p) => e.y + p[1]))
  }
  const angle = typeof e["angle"] === "number" ? e["angle"] : 0
  if (angle !== 0) {
    const cx = (x0 + x1) / 2
    const cy = (y0 + y1) / 2
    const w = (Math.abs((x1 - x0) * Math.cos(angle)) + Math.abs((y1 - y0) * Math.sin(angle))) / 2
    const h = (Math.abs((x1 - x0) * Math.sin(angle)) + Math.abs((y1 - y0) * Math.cos(angle))) / 2
    return { x: cx - w, y: cy - h, width: w * 2, height: h * 2 }
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

export const bounds = (elements: ReadonlyArray<Element>): Box | null => {
  if (elements.length === 0) return null
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const e of elements) {
    const b = boxOf(e)
    x0 = Math.min(x0, b.x)
    y0 = Math.min(y0, b.y)
    x1 = Math.max(x1, b.x + b.width)
    y1 = Math.max(y1, b.y + b.height)
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

export interface Difference {
  readonly added: Array<string>
  readonly changed: Array<string>
  readonly removed: number
}

export const difference = (before: ReadonlyArray<Element>, after: ReadonlyArray<Element>): Difference => {
  const old = new Map(alive(before).map((e) => [e.id, e]))
  const added: Array<string> = []
  const changed: Array<string> = []
  for (const e of alive(after)) {
    const o = old.get(e.id)
    if (o === undefined) added.push(e.id)
    else if (o.version !== e.version || o.versionNonce !== e.versionNonce) changed.push(e.id)
    old.delete(e.id)
  }
  return { added, changed, removed: old.size }
}

export const fileIds = (elements: ReadonlyArray<Element>): Set<string> => {
  const out = new Set<string>()
  for (const e of elements) if (!e.isDeleted && typeof e["fileId"] === "string") out.add(e["fileId"])
  return out
}

/** Palette of the editor for people: pastel backgrounds with dark text. */
export const COLORS = ["#d0bfff", "#99fff0", "#ffa8b5", "#ffec99", "#a5d8ff", "#b2f2bb", "#ffd8a8", "#eebefa"] as const
export const colorFor = (seed: string): string => {
  let h = 0
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return COLORS[h % COLORS.length]!
}

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
const wholeLength = (head: number): number => (head >= 97 ? head - 95 : 92 - head)
const isIndex = (v: string): boolean =>
  /^[A-Za-z][0-9A-Za-z]+$/.test(v) && v.length >= wholeLength(v.charCodeAt(0))

/** The next fractional index, in the format of the fractional-indexing library used by the editor. */
export const indexAfter = (last: string | null): string => {
  if (last === null) return "a0"
  if (!isIndex(last)) return last < "a0" ? "a0" : `${last}V`
  if (last < "a") return "a0"
  const digits = last.slice(1, wholeLength(last.charCodeAt(0))).split("")
  for (let i = digits.length - 1; i >= 0; i--) {
    const next = DIGITS[DIGITS.indexOf(digits[i]!) + 1]
    if (next !== undefined) {
      digits[i] = next
      return `${last[0]}${digits.join("")}`
    }
    digits[i] = "0"
  }
  return last.startsWith("z") ? `${last}V` : `${String.fromCharCode(last.charCodeAt(0) + 1)}${digits.join("")}0`
}

/** The order of the array is what the author saw: elements without a sound index get a new one, all of them. */
export const inOrder = <E extends Element>(elements: ReadonlyArray<E>): Array<E> => {
  let last = ""
  const ordered = elements.every((e) => {
    const index = indexOf(e)
    const after = isIndex(index) && index > last
    last = index
    return after
  })
  if (ordered) return [...elements]
  let index: string | null = null
  return elements.map((e) => {
    index = indexAfter(index)
    return { ...e, index }
  })
}
