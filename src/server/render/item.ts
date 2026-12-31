import type { Element } from "../../shared/Domain.ts"

export type Point = readonly [number, number]

/** An element with every field checked, so that the drawing code can trust what it reads. */
export interface Item {
  readonly id: string
  readonly type: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly angle: number
  readonly stroke: string
  readonly background: string
  readonly fillStyle: string
  readonly strokeWidth: number
  readonly strokeStyle: string
  readonly roughness: number
  readonly opacity: number
  readonly roundness: { readonly type: number; readonly value: number | null } | null
  readonly seed: number
  readonly frameId: string | null
  readonly containerId: string | null
  readonly points: ReadonlyArray<Point>
  readonly pressures: ReadonlyArray<number>
  readonly simulatePressure: boolean
  /** The same width all along, as opposed to a line that follows the pressure or the speed. */
  readonly evenWidth: boolean
  readonly streamline: number
  /** The part of an ellipse that is drawn, in radians, clockwise from the right. */
  readonly arc: { readonly start: number; readonly sweep: number } | null
  /** When a sticky note was written, in milliseconds. */
  readonly created: number | null
  readonly elbowed: boolean
  readonly startArrowhead: string | null
  readonly endArrowhead: string | null
  readonly text: string
  readonly font: number
  readonly fontSize: number
  readonly lineHeight: number
  readonly textAlign: string
  readonly name: string | null
  readonly link: string
  readonly fileId: string | null
  readonly scale: Point
  readonly crop: Crop | null
}

export interface Crop {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly naturalWidth: number
  readonly naturalHeight: number
}

const TYPES = new Set([
  "rectangle", "stickynote", "diamond", "ellipse", "line", "arrow", "freedraw", "text", "image", "frame", "magicframe", "embeddable", "iframe"
])
const FAR = 1e7
const INK = "#1e1e1e"
const NOTE = "#ffdf6b"
const TURN = Math.PI * 2
/** Names that older versions of the editor gave to the ends of an arrow. */
const OLD_HEADS: Record<string, string> = {
  dot: "circle", crowfoot_one: "cardinality_one", crowfoot_many: "cardinality_many", crowfoot_one_or_many: "cardinality_one_or_many"
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const num = (v: unknown, fallback: number, min: number, max: number): number =>
  finite(v) ? Math.min(max, Math.max(min, v)) : fallback
const str = (v: unknown): string | null => (typeof v === "string" ? v : null)
const record = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null

/** Only plain colours go through: a paint server such as url(...) could reach another host. */
export const color = (v: unknown, fallback: string): string => {
  const c = typeof v === "string" ? v.trim() : ""
  return c.length <= 64 && /^(#[0-9a-f]{3,8}|[a-z]+|(rgb|hsl)a?\([\d\s.,%/+-]+(deg)?[\d\s.,%/+-]*\))$/i.test(c) ? c : fallback
}

export const isTransparent = (c: string): boolean =>
  c === "transparent" || (c.length === 5 && c[4] === "0") || (c.length === 9 && c.slice(7) === "00")

/** Removes what XML 1.0 forbids, lone surrogates included. */
const clean = (text: string): string =>
  text.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(/[^\n\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")

const pointsOf = (v: unknown): ReadonlyArray<Point> | null => {
  if (!Array.isArray(v) || v.length === 0) return null
  const out: Array<Point> = []
  for (const p of v) {
    if (!Array.isArray(p) || !finite(p[0]) || !finite(p[1]) || Math.abs(p[0]) > FAR || Math.abs(p[1]) > FAR) return null
    out.push([p[0], p[1]])
  }
  return out
}

const cropOf = (v: unknown): Crop | null => {
  const c = record(v)
  if (c === null) return null
  const { height, naturalHeight, naturalWidth, width, x, y } = c
  return finite(x) && finite(y) && finite(width) && finite(height) && finite(naturalWidth) && finite(naturalHeight) &&
      width > 0 && height > 0 && naturalWidth > 0 && naturalHeight > 0
    ? { x, y, width, height, naturalWidth, naturalHeight }
    : null
}

const arcOf = (v: unknown): Item["arc"] => {
  const a = record(v)
  if (a === null || !finite(a["start"]) || !finite(a["sweep"]) || a["sweep"] <= 0 || a["sweep"] >= TURN - 1e-6) return null
  return { start: ((a["start"] % TURN) + TURN) % TURN, sweep: a["sweep"] }
}

/** Returns null for what cannot be drawn. */
export const itemOf = (e: Element): Item | null => {
  if (record(e) === null || typeof e.id !== "string" || !TYPES.has(e.type)) return null
  if (![e.x, e.y, e.width, e.height].every((v) => finite(v) && Math.abs(v) <= FAR)) return null
  const linear = e.type === "line" || e.type === "arrow" || e.type === "freedraw"
  const points = linear ? pointsOf(e["points"]) : null
  if (linear && points === null) return null
  const text = str(e["text"])
  if (e.type === "text" && text === null) return null

  const font = num(e["fontFamily"], 5, 0, 1000)
  const roundness = record(e["roundness"])
  const scale = Array.isArray(e["scale"]) ? e["scale"] : []
  const arrowhead = (key: string, missing: string | null): string | null => {
    const head = e.type !== "arrow" ? null : e[key] === undefined ? missing : str(e[key])
    return head === null ? null : OLD_HEADS[head] ?? head
  }
  const stroke = record(e["strokeOptions"])
  const background = color(e["backgroundColor"], "transparent")
  return {
    id: e.id,
    type: e.type,
    x: linear ? e.x : Math.min(e.x, e.x + e.width),
    y: linear ? e.y : Math.min(e.y, e.y + e.height),
    width: Math.abs(e.width),
    height: Math.abs(e.height),
    angle: num(e["angle"], 0, -1000, 1000),
    stroke: color(e["strokeColor"], INK),
    background: e.type === "stickynote" && isTransparent(background) ? NOTE : background,
    fillStyle: str(e["fillStyle"]) ?? "solid",
    strokeWidth: num(e["strokeWidth"], 2, 0.1, 500),
    strokeStyle: str(e["strokeStyle"]) ?? "solid",
    roughness: num(e["roughness"], 1, 0, 10),
    opacity: num(e["opacity"], 100, 0, 100) / 100,
    roundness: roundness === null ? null : { type: num(roundness["type"], 0, 0, 10), value: finite(roundness["value"]) ? Math.max(0, roundness["value"]) : null },
    seed: num(e["seed"], 1, -(2 ** 31), 2 ** 31),
    frameId: str(e["frameId"]),
    containerId: str(e["containerId"]),
    points: points ?? [],
    pressures: Array.isArray(e["pressures"]) ? e["pressures"].map((p) => num(p, 0.5, 0, 1)) : [],
    simulatePressure: e["simulatePressure"] !== false,
    evenWidth: stroke?.["variability"] === "constant",
    streamline: num(stroke?.["streamline"], 0.5, 0, 1),
    arc: e.type === "ellipse" ? arcOf(e["arc"]) : null,
    created: finite(e["created"]) && e["created"] > 0 && e["created"] < 8e15 ? e["created"] : null,
    elbowed: e["elbowed"] === true,
    startArrowhead: arrowhead("startArrowhead", null),
    endArrowhead: arrowhead("endArrowhead", "arrow"),
    text: clean(text ?? ""),
    font,
    fontSize: num(e["fontSize"], 20, 0.1, 10_000),
    lineHeight: num(e["lineHeight"], 1.25, 0.1, 100),
    textAlign: str(e["textAlign"]) ?? "left",
    name: str(e["name"]) === null ? null : clean(str(e["name"])!).replaceAll("\n", " "),
    link: clean(str(e["link"]) ?? "").replaceAll("\n", " "),
    fileId: str(e["fileId"]),
    scale: [num(scale[0], 1, -1, 1) < 0 ? -1 : 1, num(scale[1], 1, -1, 1) < 0 ? -1 : 1],
    crop: cropOf(e["crop"])
  }
}
