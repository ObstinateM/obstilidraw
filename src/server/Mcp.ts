import { PgClient } from "@effect/sql-pg"
import { ByteSize, Clock, Effect, Layer, Option, Predicate, Result, Schema, Semaphore } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { HttpIncomingMessage, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { CurrentCaller, Forbidden, Invalid, NotFound, Unauthorized } from "../shared/Api.ts"
import type { Element } from "../shared/Domain.ts"
import { alive, bounds, type Box, boxOf, indexAfter, textOf } from "../shared/elements.ts"
import { says } from "../shared/messages.ts"
import { Access } from "./Access.ts"
import { LooseElement, nonce, repairElements } from "./Archive.ts"
import { AppConfig } from "./Config.ts"
import { DbLayer } from "./Db.ts"
import { Drawings } from "./Drawings.ts"
import { Identity, requireUser } from "./Identity.ts"
import { Render } from "./Render.ts"
import { Rooms } from "./Rooms.ts"

// The simple description a model writes

const COLORS = {
  none: "transparent", gray: "#e9ecef", red: "#ffc9c9", pink: "#fcc2d7", purple: "#d0bfff", blue: "#a5d8ff",
  cyan: "#99e9f2", green: "#b2f2bb", yellow: "#ffec99", orange: "#ffd8a8"
} as const
const NewId = Schema.String.check(Schema.isPattern(/^[\w-]{1,40}$/))
/** Elements drawn by people have ids of their own, longer than ours. */
const AnyId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100))
const Coordinate = Schema.Finite.check(Schema.isBetween({ minimum: -1e6, maximum: 1e6 }))
const Side = Schema.Finite.check(Schema.isBetween({ minimum: 10, maximum: 10_000 }))
const Label = Schema.String.check(Schema.isMaxLength(2000))

export const NodeInput = Schema.Struct({
  id: AnyId.annotate({ description: "Your own short id for a new node (letters, digits, - and _, 40 at most), or the id of an existing shape to modify" }),
  label: Schema.optional(Label.annotate({ description: "Text inside the shape. An empty string removes it" })),
  shape: Schema.optional(Schema.Literals(["rectangle", "ellipse", "diamond"]).annotate({ description: "rectangle when omitted" })),
  color: Schema.optional(Schema.Literals(["none", "gray", "red", "pink", "purple", "blue", "cyan", "green", "yellow", "orange"])),
  x: Schema.optional(Coordinate.annotate({ description: "Left edge. Omit x and y to be placed automatically" })),
  y: Schema.optional(Coordinate.annotate({ description: "Top edge, growing downwards" })),
  width: Schema.optional(Side),
  height: Schema.optional(Side)
})
export const EdgeInput = Schema.Struct({
  id: Schema.optional(AnyId.annotate({ description: "Needed only to modify an existing arrow" })),
  from: Schema.optional(AnyId.annotate({ description: "Id of the node the arrow leaves. Required for a new arrow" })),
  to: Schema.optional(AnyId.annotate({ description: "Id of the node the arrow points at. Required for a new arrow" })),
  label: Schema.optional(Label),
  dashed: Schema.optional(Schema.Boolean)
})
export const TextInput = Schema.Struct({
  id: Schema.optional(AnyId.annotate({ description: "Needed only to modify an existing text" })),
  text: Label.check(Schema.isMinLength(1)),
  x: Schema.optional(Coordinate),
  y: Schema.optional(Coordinate),
  size: Schema.optional(Schema.Finite.check(Schema.isBetween({ minimum: 8, maximum: 200 })).annotate({ description: "Font size, 20 when omitted" }))
})
const Direction = Schema.Literals(["down", "right"]).annotate({ description: "Which way the automatic layout flows, down when omitted" })

export interface Changes {
  readonly nodes?: ReadonlyArray<typeof NodeInput.Type> | undefined
  readonly edges?: ReadonlyArray<typeof EdgeInput.Type> | undefined
  readonly texts?: ReadonlyArray<typeof TextInput.Type> | undefined
  readonly remove?: ReadonlyArray<string> | undefined
  readonly direction?: "down" | "right" | undefined
}

// Geometry

type Point = readonly [number, number]
const LINE_HEIGHT = 1.25
const PADDING = 5
const LABEL_WIDTH = 240
const GAP = 4

/** Wider than the real glyphs: text cut by its shape is worse than some air around it. */
const lineWidth = (line: string, size: number): number => {
  let ems = 0
  for (const c of line) ems += /[\u1100-\uffff]|\p{Extended_Pictographic}/u.test(c) ? 1.1 : /[MWmw@%]/.test(c) ? 0.95 : /\p{Lu}/u.test(c) ? 0.75 : /[ iltjf.,:;'!|]/.test(c) ? 0.4 : 0.6
  return ems * size
}

const measure = (text: string, size: number): { readonly width: number; readonly height: number } => {
  const lines = text.split("\n")
  return { width: Math.ceil(Math.max(...lines.map((l) => lineWidth(l, size)), size / 2)), height: lines.length * size * LINE_HEIGHT }
}

const wrap = (text: string, size: number, max: number): string =>
  text.split("\n").flatMap((line) => {
    const out: Array<string> = []
    let current = ""
    for (let word of line.split(" ")) {
      const joined = current === "" ? word : `${current} ${word}`
      if (lineWidth(joined, size) <= max) {
        current = joined
        continue
      }
      if (current !== "") out.push(current)
      while (lineWidth(word, size) > max && word.length > 1) {
        let cut = word.length - 1
        while (cut > 1 && lineWidth(word.slice(0, cut), size) > max) cut--
        out.push(word.slice(0, cut))
        word = word.slice(cut)
      }
      current = word
    }
    return [...out, current]
  }).join("\n")

/** Share of a shape its text may use, as the editor counts it. */
const roomFor = (type: string): number => (type === "ellipse" ? Math.SQRT1_2 : type === "diamond" ? 0.5 : 1)

const center = (b: Box): Point => [b.x + b.width / 2, b.y + b.height / 2]

/** Where the line from the centre of a shape towards `target` leaves the shape. */
const edgeOf = (e: Element, target: Point): Point => {
  const box = boxOf(e)
  const [cx, cy] = center(box)
  const dx = target[0] - cx
  const dy = target[1] - cy
  const length = Math.hypot(dx, dy)
  if (length === 0) return [cx, cy]
  const a = Math.max(1, box.width / 2)
  const b = Math.max(1, box.height / 2)
  const reach = e.type === "ellipse"
    ? 1 / Math.hypot(dx / a, dy / b)
    : e.type === "diamond"
    ? 1 / (Math.abs(dx) / a + Math.abs(dy) / b)
    : Math.min(dx === 0 ? Infinity : a / Math.abs(dx), dy === 0 ? Infinity : b / Math.abs(dy))
  const t = reach + GAP / length
  return [cx + dx * t, cy + dy * t]
}

// Elements

const base = (type: string, id: string, box: Box, now: number) => ({
  id, type, x: box.x, y: box.y, width: box.width, height: box.height, angle: 0,
  strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid",
  roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: nonce(), version: 1, versionNonce: nonce(),
  isDeleted: false, boundElements: [], updated: now, link: null, locked: false
})
const textFields = (text: string, size: number, containerId: string | null) => ({
  text, originalText: text, fontSize: size, fontFamily: 5, lineHeight: LINE_HEIGHT, autoResize: true, containerId,
  textAlign: containerId === null ? "left" : "center", verticalAlign: containerId === null ? "top" : "middle"
})

const idOf = (binding: unknown): string | null =>
  Predicate.hasProperty(binding, "elementId") && Predicate.isString(binding.elementId) ? binding.elementId : null
const isLinear = (e: Element) => e.type === "arrow" || e.type === "line"
const pointsOf = (e: Element): ReadonlyArray<Point> =>
  Array.isArray(e["points"]) ? (e["points"] as ReadonlyArray<Point>).map((p): Point => [e.x + p[0], e.y + p[1]]) : []
type Bound = { readonly id: string; readonly type: string }
const boundOf = (e: Element): ReadonlyArray<Bound> => (Array.isArray(e["boundElements"]) ? e["boundElements"] as ReadonlyArray<Bound> : [])
const fontSize = (e: Element): number => (Predicate.isNumber(e["fontSize"]) ? e["fontSize"] : 20)

/** The middle of a path, where the editor puts the label of an arrow. */
const middleOf = (points: ReadonlyArray<Point>): Point => {
  if (points.length % 2 === 1) return points[(points.length - 1) / 2]!
  const a = points[points.length / 2 - 1] ?? [0, 0]
  const b = points[points.length / 2] ?? a
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
}

/** A set of elements being edited: every write bumps the version so that it wins the merge. */
class Sheet {
  readonly all: Map<string, Element>
  readonly touched = new Set<string>()
  readonly now: number
  private last: string | null = null

  constructor(current: ReadonlyArray<Element>, now: number) {
    this.now = now
    this.all = new Map(current.map((e) => [e.id, e]))
    for (const e of current) {
      const index = e["index"]
      if (Predicate.isString(index) && (this.last === null || index > this.last)) this.last = index
    }
  }

  get(id: string): Element | undefined {
    const e = this.all.get(id)
    return e === undefined || e.isDeleted ? undefined : e
  }

  add(e: Element): Element {
    this.last = indexAfter(this.last)
    const version = Math.max(e.version, (this.all.get(e.id)?.version ?? 0) + 1)
    const made: Element = { ...e, version, index: this.last }
    this.all.set(e.id, made)
    this.touched.add(e.id)
    return made
  }

  patch(e: Element, fields: Readonly<Record<string, unknown>>): Element {
    const known = this.all.get(e.id) ?? e
    const version = this.touched.has(e.id) ? known.version : known.version + 1
    const next = { ...known, ...fields, id: known.id, version, versionNonce: nonce(), updated: this.now } as Element
    this.all.set(e.id, next)
    this.touched.add(e.id)
    return next
  }

  bind(id: string, entry: Bound) {
    const e = this.get(id)
    if (e !== undefined && !boundOf(e).some((b) => b.id === entry.id)) this.patch(e, { boundElements: [...boundOf(e), entry] })
  }

  unbind(id: string | null, bound: string) {
    const e = id === null ? undefined : this.get(id)
    if (e !== undefined && boundOf(e).some((b) => b.id === bound)) this.patch(e, { boundElements: boundOf(e).filter((b) => b.id !== bound) })
  }

  labelOf(id: string): Element | undefined {
    for (const e of this.all.values()) if (!e.isDeleted && e.type === "text" && e["containerId"] === id) return e
    return undefined
  }

  arrowsOf(id: string): Array<Element> {
    return alive(this.all.values()).filter((e) => isLinear(e) && (idOf(e["startBinding"]) === id || idOf(e["endBinding"]) === id))
  }

  freeId(wanted: string): string {
    let id = wanted
    for (let n = 2; this.all.has(id); n++) id = `${wanted}-${n}`
    return id
  }

  drop(e: Element) {
    if (this.get(e.id) === undefined) return
    this.patch(e, { isDeleted: true })
    const label = this.labelOf(e.id)
    if (label !== undefined) this.patch(label, { isDeleted: true })
    if (e.type === "text" && Predicate.isString(e["containerId"])) this.unbind(e["containerId"], e.id)
    if (isLinear(e)) for (const end of [e["startBinding"], e["endBinding"]]) this.unbind(idOf(end), e.id)
    else for (const arrow of this.arrowsOf(e.id)) this.drop(arrow)
    if (e.type === "frame") for (const inside of alive(this.all.values())) if (inside["frameId"] === e.id) this.patch(inside, { frameId: null })
  }
}

const placeLabel = (sheet: Sheet, owner: Element, label: Element, text: string) => {
  const size = fontSize(label)
  const max = isLinear(owner) ? LABEL_WIDTH : Math.max(size, owner.width * roomFor(owner.type) - 2 * PADDING)
  const shown = wrap(text, size, max)
  const box = measure(shown, size)
  const [cx, cy] = isLinear(owner) ? middleOf(pointsOf(owner)) : center(boxOf(owner))
  sheet.patch(label, { text: shown, originalText: text, ...box, x: cx - box.width / 2, y: cy - box.height / 2 })
}

/** Size of a new shape around its text. */
const sizeFor = (type: string, text: string, size: number) => {
  const box = measure(wrap(text, size, LABEL_WIDTH), size)
  const share = roomFor(type)
  return {
    width: Math.max(type === "diamond" ? 140 : 120, Math.ceil((box.width + 2 * PADDING + 24) / share)),
    height: Math.max(type === "diamond" ? 100 : 60, Math.ceil((box.height + 2 * PADDING + 20) / share))
  }
}

const setLabel = (sheet: Sheet, ownerId: string, text: string, keepSize: boolean) => {
  const owner = sheet.get(ownerId)
  if (owner === undefined) return
  const existing = sheet.labelOf(ownerId)
  if (text.trim() === "") {
    if (existing !== undefined) sheet.drop(existing)
    return
  }
  let label = existing
  if (label === undefined) {
    const id = sheet.freeId(`${ownerId.slice(0, 90)}-label`)
    label = sheet.add({ ...base("text", id, { x: 0, y: 0, width: 0, height: 0 }, sheet.now), ...textFields(text, isLinear(owner) ? 16 : 20, ownerId) })
    sheet.bind(ownerId, { id, type: "text" })
  }
  let shape = sheet.get(ownerId)!
  if (!isLinear(shape) && !keepSize) {
    const wanted = sizeFor(shape.type, text, fontSize(label))
    if (wanted.width > shape.width || wanted.height > shape.height) {
      const width = Math.max(shape.width, wanted.width)
      const height = Math.max(shape.height, wanted.height)
      // Growing around the centre keeps an aligned diagram aligned.
      shape = sheet.patch(shape, { width, height, x: shape.x - (width - shape.width) / 2, y: shape.y - (height - shape.height) / 2 })
    }
  }
  placeLabel(sheet, shape, label, text)
}

/** Draws the ends of an arrow again after one of its shapes moved. The bends made by hand follow. */
const route = (sheet: Sheet, id: string, moved: Point = [0, 0], bend?: ReadonlyArray<Point>) => {
  const arrow = sheet.get(id)
  if (arrow === undefined) return
  const old = pointsOf(arrow)
  const start = sheet.get(idOf(arrow["startBinding"]) ?? "")
  const end = sheet.get(idOf(arrow["endBinding"]) ?? "")
  const middle = bend ?? old.slice(1, -1).map(([x, y]): Point => [x + moved[0], y + moved[1]])
  let from = start === undefined ? old[0] ?? [arrow.x, arrow.y] : center(boxOf(start))
  let to = end === undefined ? old.at(-1) ?? from : center(boxOf(end))
  const [towards, back] = [middle[0] ?? to, middle.at(-1) ?? from]
  if (start !== undefined) from = edgeOf(start, towards)
  if (end !== undefined) to = edgeOf(end, back)
  const points = [from, ...middle, to].map(([x, y]): Point => [x - from[0], y - from[1]])
  const xs = points.map((p) => p[0])
  const ys = points.map((p) => p[1])
  const next = sheet.patch(arrow, {
    x: from[0], y: from[1], points, width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys),
    // Right-angled arrows are computed by the editor alone: this one becomes a plain arrow.
    ...(arrow["elbowed"] === true ? { elbowed: false, fixedSegments: null } : {})
  })
  const label = sheet.labelOf(id)
  if (label !== undefined) placeLabel(sheet, next, label, textOf(label))
}

// Layout

/**
 * Layers by longest path from the sources, links that close a loop left out.
 * Inside a layer, nodes follow the average place of what points at them. A link
 * that skips layers gets a lane in each of them, so that it goes round the nodes:
 * `bends` holds its points, at the place of the link in the list.
 */
export const layered = (
  sizes: ReadonlyMap<string, { readonly width: number; readonly height: number }>,
  links: ReadonlyArray<readonly [string, string]>,
  direction: "down" | "right"
): { readonly spots: Map<string, Point>; readonly bends: ReadonlyMap<number, ReadonlyArray<Point>> } => {
  const next = new Map<string, Array<string>>(Array.from(sizes.keys(), (id) => [id, []]))
  const linked = new Set<string>()
  for (const [a, b] of links) {
    if (a === b || !sizes.has(a) || !sizes.has(b)) continue
    next.get(a)!.push(b)
    linked.add(a).add(b)
  }
  const state = new Map<string, "open" | "done">()
  const order: Array<string> = []
  const parents = new Map<string, Array<string>>()
  const visit = (id: string) => {
    state.set(id, "open")
    for (const child of next.get(id)!) {
      if (state.get(child) === "open") continue
      parents.set(child, [...(parents.get(child) ?? []), id])
      if (!state.has(child)) visit(child)
    }
    state.set(id, "done")
    order.unshift(id)
  }
  const pointed = new Set(links.filter(([a, b]) => a !== b).map(([, b]) => b))
  const ids = Array.from(linked)
  for (const id of [...ids.filter((i) => !pointed.has(i)), ...ids]) if (!state.has(id)) visit(id)

  const rank = new Map<string, number>()
  for (const id of order) rank.set(id, Math.max(0, ...(parents.get(id) ?? []).map((p) => (rank.get(p) ?? -1) + 1)))
  const layers = Array.from({ length: Math.max(-1, ...rank.values()) + 1 }, (): Array<string> => [])
  for (const id of ids) layers[rank.get(id)!]!.push(id)

  // The space of an id stands for a lane: ids given by a model have none.
  const lanes = new Map<number, Array<string>>()
  let count = 0
  links.forEach(([a, b], i) => {
    if (a === b || !sizes.has(a) || !sizes.has(b)) return
    const [first, last] = rank.get(a)! < rank.get(b)! ? [a, b] : [b, a]
    const between = rank.get(last)! - rank.get(first)! - 1
    if (between < 1 || count + between > 5000) return
    count += between
    const lane = Array.from({ length: between }, (_, k) => `lane ${i} ${k}`)
    lane.forEach((id, k) => {
      layers[rank.get(first)! + 1 + k]!.push(id)
      parents.set(id, [lane[k - 1] ?? first])
    })
    parents.set(last, [...(parents.get(last) ?? []).filter((p) => p !== first), lane.at(-1)!])
    lanes.set(i, lane)
  })

  const down = direction === "down"
  const loops = new Set(links.filter(([a, b]) => a === b).map(([a]) => a))
  const across = (id: string) => {
    const size = sizes.get(id)
    // An arrow from a node to itself sticks out on the right.
    return size === undefined ? 80 : down ? size.width + (loops.has(id) ? 120 : 0) : size.height
  }
  const along = (id: string) => {
    const size = sizes.get(id)
    return size === undefined ? 0 : down ? size.height : size.width
  }
  const out = new Map<string, Point>()
  const middle = new Map<string, number>()
  const passage = new Map<string, readonly [Point, Point]>()
  let depth = 0
  for (const layer of layers) {
    const wish = new Map(layer.map((id, i) => {
      const above = (parents.get(id) ?? []).flatMap((p) => middle.get(p) ?? [])
      return [id, above.length === 0 ? i * 1e-3 : above.reduce((a, b) => a + b, 0) / above.length]
    }))
    layer.sort((a, b) => wish.get(a)! - wish.get(b)!)
    const total = layer.reduce((sum, id) => sum + across(id), 0) + 60 * (layer.length - 1)
    const thick = Math.max(...layer.map(along))
    let at = -total / 2
    for (const id of layer) {
      const deep = depth + (thick - along(id)) / 2
      const size = sizes.get(id)
      if (size === undefined) passage.set(id, down ? [[at + 40, depth], [at + 40, depth + thick]] : [[depth, at + 40], [depth + thick, at + 40]])
      else out.set(id, down ? [at, deep] : [deep, at])
      middle.set(id, at + (size === undefined ? 80 : down ? size.width : size.height) / 2)
      at += across(id) + 60
    }
    depth += thick + (down ? 100 : 160)
  }

  const bends = new Map(Array.from(lanes, ([i, lane]) => {
    // In and out of each layer, so that no corner of a taller node is cut.
    const points = lane.flatMap((id) => passage.get(id)!)
    const [a, b] = links[i]!
    return [i, rank.get(a)! < rank.get(b)! ? points : points.toReversed()] as const
  }))

  // What nothing links goes to a grid underneath.
  const alone = Array.from(sizes.keys()).filter((id) => !linked.has(id))
  const placed = Array.from(out, ([id, [x, y]]) => ({ x, y, ...sizes.get(id)! }))
  const left = placed.length === 0 ? 0 : Math.min(...placed.map((b) => b.x))
  let y = placed.length === 0 ? 0 : Math.max(...placed.map((b) => b.y + b.height)) + 100
  const columns = Math.ceil(Math.sqrt(alone.length))
  const cell = Math.max(0, ...alone.map((id) => sizes.get(id)!.width)) + 60
  for (let i = 0; i < alone.length; i += columns) {
    const row = alone.slice(i, i + columns)
    for (const [c, id] of row.entries()) out.set(id, [left + c * cell, y])
    y += Math.max(...row.map((id) => sizes.get(id)!.height)) + 60
  }
  return { spots: out, bends }
}

/**
 * Applies a simple description to a drawing and returns the elements to send,
 * complete enough for the editor. Fails with a sentence written for the model.
 */
export const applyChanges = (
  current: ReadonlyArray<Element>,
  changes: Changes,
  now: number
): Result.Result<{ readonly elements: Array<Element>; readonly edges: Array<string>; readonly texts: Array<string> }, string> => {
  const sheet = new Sheet(current, now)
  const nodes = changes.nodes ?? []
  const edges = changes.edges ?? []
  const direction = changes.direction ?? "down"
  const moves = new Map<string, Point>()
  const isShape = (e: Element | undefined): e is Element => e !== undefined && !isLinear(e) && !(e.type === "text" && Predicate.isString(e["containerId"]))

  const unknown = (changes.remove ?? []).filter((id) => sheet.get(id) === undefined)
  if (unknown.length > 0) return Result.fail(`No element has the id ${unknown.join(", ")}. Read the drawing again.`)
  for (const id of changes.remove ?? []) sheet.drop(sheet.all.get(id)!)

  const twice = nodes.find((n, i) => nodes.findIndex((o) => o.id === n.id) !== i)
  if (twice !== undefined) return Result.fail(`Two nodes have the id ${twice.id}.`)

  const fresh: Array<typeof NodeInput.Type> = []
  for (const n of nodes) {
    const e = sheet.get(n.id)
    if (e === undefined) {
      if (Option.isNone(Schema.decodeOption(NewId)(n.id))) return Result.fail(`The id ${n.id} is not allowed: use letters, digits, - and _, 40 at most.`)
      if ((n.x === undefined) !== (n.y === undefined)) return Result.fail(`Node ${n.id} needs both x and y, or none of them.`)
      fresh.push(n)
      continue
    }
    if (!isShape(e)) return Result.fail(`${n.id} is ${isLinear(e) ? "an arrow or a line: use edges" : "the label of another element: change that element"}.`)
    if (e.type === "text" && n.label !== undefined) return Result.fail(`${n.id} is a free text: use texts to change it.`)
    const before = center(boxOf(e))
    const box = boxOf(e)
    const shaped = ["rectangle", "ellipse", "diamond"].includes(e.type)
    const wasSized = n.width !== undefined || n.height !== undefined
    if (wasSized && !shaped && e.type !== "image" && e.type !== "frame") return Result.fail(`${n.id} cannot be resized here.`)
    sheet.patch(e, {
      x: e.x + (n.x === undefined ? 0 : n.x - box.x),
      y: e.y + (n.y === undefined ? 0 : n.y - box.y),
      width: n.width ?? e.width,
      height: n.height ?? e.height,
      ...(n.color === undefined ? {} : { backgroundColor: COLORS[n.color], ...(n.color === "none" ? {} : { fillStyle: "solid" }) }),
      ...(n.shape === undefined || !shaped ? {} : { type: n.shape, roundness: n.shape === "ellipse" ? null : { type: n.shape === "rectangle" ? 3 : 2 } })
    })
    const label = sheet.labelOf(n.id)
    const text = n.label ?? (label === undefined ? undefined : textOf(label))
    if (text !== undefined && shaped) setLabel(sheet, n.id, text, wasSized)
    const after = center(boxOf(sheet.get(n.id)!))
    moves.set(n.id, [after[0] - before[0], after[1] - before[1]])
  }

  // New nodes: those without a position are laid out together, clear of everything else.
  const sizes = new Map(fresh.map((n) => {
    const wanted = sizeFor(n.shape ?? "rectangle", n.label ?? "", 20)
    return [n.id, { width: n.width ?? wanted.width, height: n.height ?? wanted.height }]
  }))
  const given = fresh.filter((n) => n.x !== undefined)
  const floating = fresh.filter((n) => n.x === undefined)
  const { bends, spots } = layered(
    new Map(floating.map((n) => [n.id, sizes.get(n.id)!])),
    edges.map((e) => [e.from ?? "", e.to ?? ""] as const),
    direction
  )
  const taken = bounds([
    ...alive(sheet.all.values()),
    ...given.map((n) => ({ ...base("rectangle", n.id, { x: n.x!, y: n.y!, ...sizes.get(n.id)! }, now) }))
  ])
  const area = bounds(floating.map((n) => {
    const [x, y] = spots.get(n.id)!
    return base("rectangle", n.id, { x, y, ...sizes.get(n.id)! }, now)
  }))
  const shift: Point = taken === null || area === null
    ? [0, 0]
    : [taken.x + taken.width / 2 - area.x - area.width / 2, taken.y + taken.height + 100 - area.y]
  for (const n of fresh) {
    const [sx, sy] = spots.get(n.id) ?? [0, 0]
    const shape = n.shape ?? "rectangle"
    sheet.add({
      ...base(shape, n.id, { x: n.x ?? sx + shift[0], y: n.y ?? sy + shift[1], ...sizes.get(n.id)! }, now),
      backgroundColor: COLORS[n.color ?? "none"],
      roundness: shape === "ellipse" ? null : { type: shape === "rectangle" ? 3 : 2 }
    })
    if (n.label !== undefined) setLabel(sheet, n.id, n.label, true)
  }

  const madeEdges: Array<string> = []
  for (const [place, input] of edges.entries()) {
    const known = input.id === undefined ? undefined : sheet.get(input.id)
    if (known !== undefined && known.type !== "arrow") return Result.fail(`${known.id} is not an arrow.`)
    const from = input.from ?? idOf(known?.["startBinding"])
    const to = input.to ?? idOf(known?.["endBinding"])
    if (known === undefined && (from === null || to === null)) return Result.fail("A new arrow needs from and to.")
    const missing = [from, to].find((id) => id !== null && !isShape(sheet.get(id)))
    if (missing !== undefined) return Result.fail(`No node has the id ${missing}, used by an arrow.`)
    let id: string
    let bend: Array<Point> | undefined
    if (known === undefined) {
      if (input.id !== undefined && Option.isNone(Schema.decodeOption(NewId)(input.id))) {
        return Result.fail(`The id ${input.id} is not allowed: use letters, digits, - and _, 40 at most.`)
      }
      id = sheet.freeId(input.id ?? `${from!.slice(0, 40)}-to-${to!.slice(0, 40)}`)
      const a = boxOf(sheet.get(from!)!)
      const b = boxOf(sheet.get(to!)!)
      const [ax, ay] = center(a)
      const [bx, by] = center(b)
      if (from === to) {
        const right = a.x + a.width + 60
        bend = [[right, ay - a.height / 3], [right, ay + a.height / 3]]
      } else if (bends.has(place)) {
        bend = bends.get(place)!.map(([x, y]): Point => [x + shift[0], y + shift[1]])
      } else {
        // Two arrows between the same nodes would hide each other: the next ones go round.
        const others = sheet.arrowsOf(from!).filter((o) => [idOf(o["startBinding"]), idOf(o["endBinding"])].includes(to)).length
        if (others > 0) {
          // The side is counted from the same end whatever the direction, so that opposite arrows part.
          const flip = from! < to! ? 1 : -1
          const away = (others % 2 === 1 ? 1 : -1) * 50 * Math.ceil(others / 2) * flip
          const length = Math.hypot(bx - ax, by - ay) || 1
          bend = [[(ax + bx) / 2 - ((by - ay) / length) * away, (ay + by) / 2 + ((bx - ax) / length) * away]]
        }
      }
      sheet.add({
        ...base("arrow", id, { x: ax, y: ay, width: 0, height: 0 }, now),
        points: [[0, 0], [bx - ax, by - ay]], lastCommittedPoint: null, startArrowhead: null, endArrowhead: "arrow", elbowed: false,
        startBinding: null, endBinding: null, roundness: { type: 2 }, strokeStyle: input.dashed === true ? "dashed" : "solid"
      })
    } else {
      id = known.id
      for (const [end, now] of [["startBinding", from], ["endBinding", to]] as const) {
        const was = idOf(known[end])
        if (was !== null && was !== now) sheet.unbind(was, id)
      }
      // The old bends mean nothing between other shapes.
      if (input.from !== undefined || input.to !== undefined) bend = []
      if (input.dashed !== undefined) sheet.patch(known, { strokeStyle: input.dashed ? "dashed" : "solid" })
    }
    const arrow = sheet.get(id)!
    const bound = (end: "startBinding" | "endBinding", target: string | null) =>
      target === null || target === idOf(arrow[end]) ? {} : { [end]: { elementId: target, focus: 0, gap: GAP } }
    sheet.patch(arrow, { ...bound("startBinding", from), ...bound("endBinding", to) })
    for (const end of [from, to]) if (end !== null) sheet.bind(end, { id, type: "arrow" })
    if (bend !== undefined || known === undefined) route(sheet, id, [0, 0], bend)
    if (input.label !== undefined) setLabel(sheet, id, input.label, true)
    madeEdges.push(id)
  }

  const reroute = new Set(Array.from(moves.keys()).flatMap((id) => sheet.arrowsOf(id).map((a) => a.id)))
  for (const id of reroute) {
    const arrow = sheet.get(id)!
    const [a, b] = [arrow["startBinding"], arrow["endBinding"]].map((end): Point => moves.get(idOf(end) ?? "") ?? [0, 0])
    route(sheet, id, [(a![0] + b![0]) / 2, (a![1] + b![1]) / 2])
  }

  const madeTexts: Array<string> = []
  for (const input of changes.texts ?? []) {
    const known = input.id === undefined ? undefined : sheet.get(input.id)
    if (known !== undefined && (known.type !== "text" || Predicate.isString(known["containerId"]))) {
      return Result.fail(`${known.id} is not a free text: change the node or the arrow that holds it.`)
    }
    const size = input.size ?? (known === undefined ? 20 : fontSize(known))
    const box = measure(input.text, size)
    if (known === undefined) {
      if (input.id !== undefined && Option.isNone(Schema.decodeOption(NewId)(input.id))) {
        return Result.fail(`The id ${input.id} is not allowed: use letters, digits, - and _, 40 at most.`)
      }
      const under = bounds(alive(sheet.all.values()))
      const id = sheet.freeId(input.id ?? "text")
      sheet.add({
        ...base("text", id, { x: input.x ?? under?.x ?? 0, y: input.y ?? (under === null ? 0 : under.y + under.height + 40), ...box }, now),
        ...textFields(input.text, size, null)
      })
      madeTexts.push(id)
    } else {
      sheet.patch(known, { text: input.text, originalText: input.text, fontSize: size, ...box, x: input.x ?? known.x, y: input.y ?? known.y })
      madeTexts.push(known.id)
    }
  }
  return Result.succeed({ elements: Array.from(sheet.touched, (id) => sheet.all.get(id)!), edges: madeEdges, texts: madeTexts })
}

const TYPES = ["rectangle", "stickynote", "ellipse", "diamond", "arrow", "line", "freedraw", "text", "image", "frame", "magicframe", "embeddable", "iframe"]

/** Raw elements from a model: known ids are patched, new ones completed. */
export const applyRaw = (
  current: ReadonlyArray<Element>,
  raw: ReadonlyArray<Readonly<Record<string, unknown>>>,
  now: number
): Result.Result<Array<Element>, string> => {
  const sheet = new Sheet(current, now)
  for (const r of raw) {
    const known = Predicate.isString(r["id"]) ? sheet.get(r["id"]) : undefined
    const merged = known === undefined
      ? { ...base(String(r["type"]), "", { x: 0, y: 0, width: 0, height: 0 }, now), ...(r["type"] === "text" ? textFields(String(r["text"] ?? ""), 20, null) : {}), ...r }
      : { ...known, ...r }
    const loose = Schema.decodeOption(LooseElement)(merged)
    const name = Predicate.isString(r["id"]) ? r["id"] : "without id"
    if (Option.isNone(loose) || !TYPES.includes(loose.value.type)) return Result.fail(`Element ${name}: type, x and y must be valid.`)
    if (["arrow", "line", "freedraw"].includes(loose.value.type)) {
      const points = loose.value["points"]
      if (!Array.isArray(points) || points.length < 2 || !points.every((p) => Array.isArray(p) && p.length >= 2 && p.every(Number.isFinite))) {
        return Result.fail(`Element ${name}: points must hold at least two [x, y] pairs.`)
      }
    }
    if (known !== undefined) {
      if (r["isDeleted"] === true) sheet.drop(known)
      else sheet.patch(known, repairElements([loose.value], now)[0]!)
      continue
    }
    const made = repairElements([{ ...loose.value, id: r["id"] ?? crypto.randomUUID() }], now)[0]
    if (made !== undefined) sheet.add(made)
  }
  return Result.succeed(Array.from(sheet.touched, (id) => sheet.all.get(id)!))
}

/** A drawing as a model reads it: labels folded in their shape, arrows told by what they link. */
export const describeElements = (elements: ReadonlyArray<Element>) => {
  const live = alive(elements)
  const byId = new Map(live.map((e) => [e.id, e]))
  const labels = new Map(live.flatMap((e) => (e.type === "text" && Predicate.isString(e["containerId"]) && byId.has(e["containerId"]) ? [[e["containerId"], e] as const] : [])))
  const name = (e: Element) => {
    const label = labels.get(e.id)
    return label === undefined ? textOf(e) : textOf(label)
  }
  const end = (binding: unknown) => {
    const target = byId.get(idOf(binding) ?? "")
    if (target === undefined) return undefined
    const text = name(target)
    return { id: target.id, ...(text === "" ? {} : { label: text.slice(0, 200) }) }
  }
  return live.flatMap((e) => {
    if (e.type === "text" && labels.get(String(e["containerId"])) === e) return []
    const box = boxOf(e)
    const text = name(e)
    const from = isLinear(e) ? end(e["startBinding"]) : undefined
    const to = isLinear(e) ? end(e["endBinding"]) : undefined
    const color = e["backgroundColor"]
    const frame = e["frameId"]
    return [{
      id: e.id,
      type: e.type,
      x: Math.round(box.x),
      y: Math.round(box.y),
      width: Math.round(box.width),
      height: Math.round(box.height),
      ...(text === "" ? {} : { text }),
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
      ...(Predicate.isString(color) && color !== "transparent" ? { color } : {}),
      ...(Predicate.isString(frame) ? { frame } : {})
    }]
  })
}

// Tools

const Uuid = Schema.String.check(Schema.isPattern(/^[0-9a-fA-F-]{36}$/))
const DrawingId = Uuid.annotate({ description: "Id of the drawing, from list_drawings, search_drawings or create_drawing" })
const Failure = Schema.Union([NotFound, Forbidden, Unauthorized, Invalid])
const Title = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))
const Raw = Schema.Array(Schema.Record(Schema.String, Schema.Unknown)).check(Schema.isMaxLength(5000))
const Nodes = Schema.Array(NodeInput).check(Schema.isMaxLength(500))
const Edges = Schema.Array(EdgeInput).check(Schema.isMaxLength(1000))
const Texts = Schema.Array(TextInput).check(Schema.isMaxLength(500))
const Listed = Schema.Struct({
  id: Schema.String, title: Schema.String, collectionId: Schema.String, collection: Schema.String, access: Schema.String, updatedAt: Schema.String
})
const Made = Schema.Struct({
  id: Schema.String, title: Schema.String, url: Schema.String,
  edges: Schema.Array(Schema.String).annotate({ description: "Ids of the arrows, in the order given" }),
  texts: Schema.Array(Schema.String).annotate({ description: "Ids of the free texts, in the order given" })
})
const common = { failure: Failure, dependencies: [CurrentCaller] }
const reading = <T extends Tool.Any>(tool: T): T =>
  tool.annotate(Tool.Readonly, true).annotate(Tool.Destructive, false).annotate(Tool.Idempotent, true).annotate(Tool.OpenWorld, false) as T
const writing = <T extends Tool.Any>(tool: T, destructive: boolean): T =>
  tool.annotate(Tool.Destructive, destructive).annotate(Tool.OpenWorld, false) as T

const Tools = Toolkit.make(
  reading(Tool.make("list_collections", {
    ...common,
    description: "Lists the collections (folders of drawings) you can open, the workspace each one is in, and what you may do there: read, comment, edit or manage. The personal ones hold drafts.",
    success: Schema.Struct({
      collections: Schema.Array(Schema.Struct({
        id: Schema.String, name: Schema.String, workspace: Schema.String, personal: Schema.Boolean, access: Schema.String, drawings: Schema.Finite
      }))
    })
  })),
  reading(Tool.make("list_drawings", {
    ...common,
    description: "Lists the drawings you can open, most recently modified first, in one collection or everywhere.",
    parameters: Schema.Struct({
      collectionId: Schema.optional(Uuid),
      limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })).annotate({ description: "100 when omitted" }))
    }),
    success: Schema.Struct({ drawings: Schema.Array(Listed), total: Schema.Finite })
  })),
  reading(Tool.make("search_drawings", {
    ...common,
    description: "Searches the titles, the texts inside the drawings and the comments. Accents and case are ignored.",
    parameters: Schema.Struct({
      query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
      where: Schema.optional(Schema.Literals(["title", "text", "comment"])),
      collectionId: Schema.optional(Uuid)
    }),
    success: Schema.Struct({
      hits: Schema.Array(Schema.Struct({
        drawingId: Schema.String, title: Schema.String, collection: Schema.String, foundIn: Schema.String, text: Schema.String, elementId: Schema.NullOr(Schema.String)
      }))
    })
  })),
  reading(Tool.make("read_drawing", {
    ...common,
    description: "Reads the content of a drawing: each shape with its id, position, size and text, and each arrow with the shapes it links. Labels are given inside their shape or arrow. Use capture_drawing to see freehand strokes and images. Set raw to get the full Excalidraw elements instead, which are much longer.",
    parameters: Schema.Struct({ drawingId: DrawingId, raw: Schema.optional(Schema.Boolean) }),
    success: Schema.Struct({
      id: Schema.String, title: Schema.String, collection: Schema.String, access: Schema.String, url: Schema.String,
      total: Schema.Finite, truncated: Schema.Boolean, elements: Schema.Array(Schema.Record(Schema.String, Schema.Unknown))
    })
  })),
  reading(Tool.make("capture_drawing", {
    ...common,
    description: "Returns a PNG picture of a drawing, or only of some of its elements.",
    parameters: Schema.Struct({
      drawingId: DrawingId,
      width: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 1600 })).annotate({ description: "In pixels, 1200 when omitted" })),
      elementIds: Schema.optional(Schema.Array(AnyId).check(Schema.isMaxLength(1000)))
    }),
    success: Schema.Uint8ArrayFromBase64
  })),
  writing(Tool.make("create_drawing", {
    ...common,
    description: "Creates a drawing from nodes, arrows and free texts. Leave out the positions unless the layout matters: nodes are then placed in layers that follow the arrows. Without collectionId it goes to your drafts. Raw Excalidraw elements are accepted too, for what the simple form cannot express.",
    parameters: Schema.Struct({
      title: Title,
      collectionId: Schema.optional(Uuid),
      nodes: Schema.optional(Nodes),
      edges: Schema.optional(Edges),
      texts: Schema.optional(Texts),
      direction: Schema.optional(Direction),
      elements: Schema.optional(Raw.annotate({ description: "Raw Excalidraw elements, added on top" }))
    }),
    success: Made
  }), false),
  writing(Tool.make("update_drawing", {
    ...common,
    description: "Changes a drawing without touching the rest, even while people are editing it. A node, edge or text whose id exists is modified, only in the fields you give; the others are added. Removing a node also removes its label and the arrows attached to it. Moving a node moves its label and its arrows. Read the drawing first to know the ids.",
    parameters: Schema.Struct({
      drawingId: DrawingId,
      nodes: Schema.optional(Nodes),
      edges: Schema.optional(Edges),
      texts: Schema.optional(Texts),
      remove: Schema.optional(Schema.Array(AnyId).check(Schema.isMaxLength(5000)).annotate({ description: "Ids of the elements to delete" })),
      direction: Schema.optional(Direction),
      elements: Schema.optional(Raw.annotate({ description: "Raw Excalidraw elements: those with a known id only need the fields to change" }))
    }),
    success: Made
  }), true),
  writing(Tool.make("rename_drawing", {
    ...common,
    description: "Changes the title of a drawing.",
    parameters: Schema.Struct({ drawingId: DrawingId, title: Title }),
    success: Schema.Struct({ id: Schema.String, title: Schema.String })
  }), false),
  writing(Tool.make("trash_drawing", {
    ...common,
    description: "Moves a drawing to the trash, where people can restore it for 30 days.",
    parameters: Schema.Struct({ drawingId: DrawingId }),
    success: Schema.Struct({ trashed: Schema.Boolean })
  }), true)
)

const MAX_READ = 2000

const Handlers = Tools.toLayer(Effect.gen(function*() {
  const sql = yield* PgClient.PgClient
  const { publicUrl } = yield* AppConfig
  const access = yield* Access
  const drawings = yield* Drawings
  const rooms = yield* Rooms
  const render = yield* Render
  const turns = yield* Semaphore.make(2)
  const url = (id: string) => `${publicUrl.replace(/\/+$/, "")}/d/${id}`

  const compute = Effect.fnUntraced(function*(current: ReadonlyArray<Element>, input: Changes & { readonly elements?: ReadonlyArray<Readonly<Record<string, unknown>>> | undefined }) {
    const now = yield* Clock.currentTimeMillis
    const invalid = (message: string) => new Invalid({ message })
    const simple = yield* Effect.fromResult(applyChanges(current, input, now)).pipe(Effect.mapError(invalid))
    if (input.elements === undefined || input.elements.length === 0) return simple
    const merged = new Map([...current, ...simple.elements].map((e) => [e.id, e]))
    const raw = yield* Effect.fromResult(applyRaw(Array.from(merged.values()), input.elements, now)).pipe(Effect.mapError(invalid))
    return { ...simple, elements: Array.from(new Map([...simple.elements, ...raw].map((e) => [e.id, e])).values()) }
  })

  return {
    list_collections: Effect.fn(function*() {
      const user = yield* requireUser()
      const rows = yield* sql<{ id: string; name: string; workspace: string; personal: boolean; drawings: number }>`
        SELECT c.id, c.name, coalesce(s.name, o.name) AS workspace, c.personal_of IS NOT NULL AS personal,
          (SELECT count(*)::int FROM drawings d WHERE d.collection_id = c.id AND d.deleted_at IS NULL) AS drawings
        FROM collections c JOIN workspaces s ON s.id = c.workspace_id LEFT JOIN users o ON o.id = s.personal_of
        WHERE EXISTS (SELECT 1 FROM workspace_members w WHERE w.workspace_id = s.id AND w.user_id = ${user.id})
        ORDER BY s.id <> ${user.id}, s.personal_of IS NOT NULL, lower(coalesce(s.name, o.name)), c.personal_of IS NULL, lower(c.name)`.pipe(Effect.orDie)
      const collections = yield* Effect.forEach(rows, (row) =>
        access.collection(row.id, "read").pipe(Effect.map((level) => [{ ...row, access: level }]), Effect.orElseSucceed(() => [])))
      return { collections: collections.flat() }
    }),
    list_drawings: Effect.fn(function*({ collectionId, limit }) {
      const all = yield* drawings.list({ collectionId })
      return {
        total: all.length,
        drawings: all.toSorted((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).slice(0, limit ?? 100).map((d) => ({
          id: d.id, title: d.title, collectionId: d.collectionId, collection: d.collectionName, access: d.access, updatedAt: d.updatedAt.toISOString()
        }))
      }
    }),
    search_drawings: Effect.fn(function*({ collectionId, query, where }) {
      const hits = yield* drawings.search({ q: query, where, collectionId })
      return {
        hits: hits.map((h) => ({ drawingId: h.drawingId, title: h.title, collection: h.collectionName, foundIn: h.kind, text: h.text, elementId: h.elementId }))
      }
    }),
    read_drawing: Effect.fn(function*({ drawingId, raw }) {
      const d = yield* drawings.summary(drawingId)
      const { elements } = yield* rooms.current(drawingId)
      const all: ReadonlyArray<Readonly<Record<string, unknown>>> = raw === true ? alive(elements) : describeElements(elements)
      return {
        id: d.id, title: d.title, collection: d.collectionName, access: d.access, url: url(d.id),
        total: all.length, truncated: all.length > MAX_READ, elements: all.slice(0, MAX_READ)
      }
    }),
    capture_drawing: Effect.fn(function*({ drawingId, elementIds, width }) {
      yield* access.drawing(drawingId, "read")
      const { appState, elements } = yield* rooms.current(drawingId)
      const wanted = elementIds === undefined ? null : new Set(elementIds)
      const shown = alive(elements).filter((e) => wanted === null || wanted.has(e.id) || wanted.has(String(e["containerId"])))
      if (shown.length === 0) return yield* new Invalid({ message: "There is nothing to show" })
      const background = appState["viewBackgroundColor"]
      const files = yield* drawings.filesFor(drawingId, shown)
      return yield* turns.withPermit(render.png({
        elements: shown, files, background: Predicate.isString(background) ? background : "#ffffff", width: width ?? 1200, maxHeight: 1600
      }))
    }),
    create_drawing: Effect.fn(function*({ collectionId, title, ...input }) {
      yield* requireUser("write")
      const { edges, elements, texts } = yield* compute([], input)
      const made = yield* drawings.create({ title, collectionId, elements })
      return { id: made.id, title: made.title, url: url(made.id), edges, texts }
    }),
    update_drawing: Effect.fn(function*({ drawingId, ...input }) {
      yield* requireUser("write")
      yield* access.drawing(drawingId, "edit")
      const { edges, elements, texts } = yield* compute((yield* rooms.current(drawingId)).elements, input)
      if (elements.length > 0) yield* drawings.putElements(drawingId, elements)
      const d = yield* drawings.summary(drawingId)
      return { id: d.id, title: d.title, url: url(d.id), edges, texts }
    }),
    rename_drawing: Effect.fn(function*({ drawingId, title }) {
      const d = yield* drawings.update(drawingId, { title })
      return { id: d.id, title: d.title }
    }),
    trash_drawing: Effect.fn(function*({ drawingId }) {
      yield* drawings.trash(drawingId)
      return { trashed: true }
    })
  }
})).pipe(Layer.provide([DbLayer, Access.layer, Drawings.layer, Rooms.layer, Render.layer]))

/** Only a key opens this door: with the cookie, any page could make a browser act for its owner. */
const KeyOnly = HttpRouter.middleware<{ provides: CurrentCaller }>()(
  Effect.gen(function*() {
    const identity = yield* Identity
    const refuse = (message: string, detail: string) =>
      HttpServerResponse.jsonUnsafe({ _tag: "Unauthorized", message }, { status: 401, headers: { "www-authenticate": `Bearer${detail}` } })
    return (httpEffect) =>
      Effect.gen(function*() {
        const request = yield* HttpServerRequest.HttpServerRequest
        if (request.headers["authorization"] === undefined) return refuse(says("An API key is needed"), "")
        const caller = yield* Effect.option(identity.identify(request))
        if (Option.isNone(caller) || caller.value.key === null) return refuse(says("This API key is not valid"), ` error="invalid_token"`)
        return yield* httpEffect.pipe(
          Effect.provideService(CurrentCaller, { ...caller.value, link: null }),
          Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.mebibytes(20))
        )
      })
  })
).layer.pipe(Layer.provide(Identity.layer))

export const McpLayer = Layer.unwrap(Effect.gen(function*() {
  const config = yield* AppConfig
  return McpServer.layerHttp({
    name: "obstilidraw",
    version: config.version,
    instructions: "Obstilidraw is a shared whiteboard. Find a drawing with list_drawings or search_drawings, read it before changing it, and look at the result with capture_drawing.",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26, McpProtocol.v2024_11_05],
    allowSubscriptions: false,
    allowSessionTermination: true,
    maxSessions: 1000,
    registrations: McpServer.toolkit(Tools, {
      content: { capture_drawing: (data) => [{ type: "image", data, mimeType: "image/png" }] }
    }).pipe(Layer.provide(Handlers))
  })
})).pipe(Layer.provide(KeyOnly))
