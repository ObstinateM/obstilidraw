import { getStroke } from "perfect-freehand"
import rough from "roughjs"
import type { Drawable, Op, Options } from "roughjs/bin/core"
import { Random } from "roughjs/bin/math.js"
import { isTransparent, type Item, type Point } from "./item.ts"

/*
 * A port of shape.ts, bounds.ts and stickyNote.ts of the element package of Excalidraw. The order of the
 * calls and the options matter: with the same seed they give the same hand drawn strokes.
 */

const generator = rough.generator()

type P = [number, number]
export type Four = readonly [number, number, number, number]

export const rotate = ([x, y]: Point, [cx, cy]: Point, angle: number): P => [
  (x - cx) * Math.cos(angle) - (y - cy) * Math.sin(angle) + cx,
  (x - cx) * Math.sin(angle) + (y - cy) * Math.cos(angle) + cy
]
const distance = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1])

export const cornerRadius = (size: number, item: Item): number => {
  switch (item.roundness?.type) {
    case 1:
    case 2:
      return size * 0.25
    case 3: {
      const fixed = item.roundness.value ?? 32
      return size <= fixed / 0.25 ? size * 0.25 : fixed
    }
    default:
      return 0
  }
}

export const isLoop = (points: ReadonlyArray<Point>): boolean =>
  points.length >= 3 && distance(points[0]!, points[points.length - 1]!) <= 8

/** The editor uses the declared size here, not the one of the points. */
const roughnessOf = (item: Item): number => {
  const max = Math.max(item.width, item.height)
  const min = Math.min(item.width, item.height)
  const linear = item.type === "line" || item.type === "arrow"
  const roundable = item.type !== "ellipse" && item.type !== "arrow" && item.type !== "freedraw"
  if ((min >= 20 && max >= 50) || (min >= 15 && item.roundness !== null && roundable) || (linear && max >= 50)) {
    return item.roughness
  }
  return Math.min(item.roughness / (max < 10 ? 3 : 2), 2.5)
}

const dotted = (width: number): Array<number> => [1.5, 6 + width]

/** Past these sizes a pattern is invisible once scaled to an image, and very slow to compute. */
const MAX_PATTERN = 50_000
const MAX_PATTERN_LINES = 1500
const MAX_DASHES = 5000

const extent = (item: Item): number => {
  let size = Math.max(item.width, item.height)
  for (const [x, y] of item.points) size = Math.max(size, Math.abs(x), Math.abs(y))
  return size
}

const optionsOf = (item: Item, continuous = false): Options => {
  const solid = item.strokeStyle !== "dashed" && item.strokeStyle !== "dotted"
  const size = extent(item)
  const dash = item.strokeStyle === "dashed" ? [8, 8 + item.strokeWidth] : dotted(item.strokeWidth)
  const options: Options = {
    seed: item.seed,
    disableMultiStroke: !solid,
    strokeWidth: solid ? item.strokeWidth : item.strokeWidth + 0.5,
    fillWeight: item.strokeWidth / 2,
    hachureGap: Math.max(item.strokeWidth * 4, size / MAX_PATTERN_LINES),
    roughness: roughnessOf(item),
    stroke: item.stroke,
    preserveVertices: continuous || item.roughness < 2
  }
  if (!solid && size / (dash[0]! + dash[1]!) < MAX_DASHES) options.strokeLineDash = dash
  const closed = item.type !== "arrow" && (item.points.length === 0 || isLoop(item.points))
  if (closed && !isTransparent(item.background)) {
    options.fill = item.background
    options.fillStyle = size > MAX_PATTERN ? "solid" : item.fillStyle
  }
  if (item.type === "ellipse") options.curveFitting = 1
  return options
}

const diamondPoints = (item: Item): ReadonlyArray<P> => {
  const x = Math.floor(item.width / 2) + 1
  const y = Math.floor(item.height / 2) + 1
  return [[x, 0], [item.width, y], [x, item.height], [0, y]]
}

const curveOps = (shape: Drawable | undefined): ReadonlyArray<Op> =>
  shape === undefined ? [] : (shape.sets.find((s) => s.type === "path") ?? shape.sets[0])?.ops ?? []

const HEAD_SIZE: Record<string, number> = { arrow: 25, diamond: 12, diamond_outline: 12, cardinality_one: 20 }

/** `offset` moves the head along the arrow, in head sizes, for those made of several parts. */
const arrowheadPoints = (item: Item, shape: Drawable, start: boolean, head: string, offset = 0): Array<number> | null => {
  const ops = curveOps(shape)
  if (ops.length < 2) return null
  const index = start ? 1 : ops.length - 1
  const d = ops[index]!.data
  if (d.length !== 6) return null
  const before = ops[index - 1]!
  const p0 = (before.op === "move" ? before.data.slice(0, 2) : before.data.slice(4, 6)) as P
  const at = (t: number, i: 0 | 1): number =>
    (1 - t) ** 3 * d[4 + i]! + 3 * t * (1 - t) ** 2 * d[2 + i]! + 3 * t ** 2 * (1 - t) * d[i]! + p0[i] * t ** 3
  const [endX, endY]: P = start ? p0 : [d[4]!, d[5]!]
  const x1 = at(0.3, 0)
  const y1 = at(0.3, 1)
  const reach = Math.hypot(endX - x1, endY - y1)
  if (reach === 0) return null

  const { points } = item
  const tip = start ? points[0]! : points[points.length - 1]!
  const next: Point = points.length > 1 ? (start ? points[1]! : points[points.length - 2]!) : [0, 0]
  const rhombus = head === "diamond" || head === "diamond_outline"
  const size = Math.min(HEAD_SIZE[head] ?? 15, distance(tip, next) * (rhombus ? 0.25 : 0.5))
  const nx = (endX - x1) / reach
  const ny = (endY - y1) / reach
  const x2 = endX - nx * size * offset
  const y2 = endY - ny * size * offset
  const xs = x2 - nx * size
  const ys = y2 - ny * size
  if (head === "circle" || head === "circle_outline") {
    return [x2, y2, Math.hypot(ys - y2, xs - x2) + item.strokeWidth - 2]
  }
  // A short arrow opens its head wider, or it would look like a plain line.
  const open = 20 + 10 * Math.min(1, Math.max(0, (25 - size) / 15))
  const angle = ((head === "bar" ? 90 : head === "arrow" ? open : 25) * Math.PI) / 180
  if (head === "cardinality_many") {
    return [xs, ys, ...rotate([x2, y2], [xs, ys], -angle), ...rotate([x2, y2], [xs, ys], angle)]
  }
  const a = rotate([xs, ys], [x2, y2], -angle)
  const b = rotate([xs, ys], [x2, y2], angle)
  if (rhombus) {
    const far = start
      ? rotate([x2 + size * 2, y2], [x2, y2], Math.atan2(next[1] - y2, next[0] - x2))
      : rotate([x2 - size * 2, y2], [x2, y2], Math.atan2(y2 - next[1], x2 - next[0]))
    return [x2, y2, ...a, ...far, ...b]
  }
  return [x2, y2, ...a, ...b]
}

/** What an arrow carries at one end: one or several small shapes. */
const arrowhead = (item: Item, shape: Drawable, start: boolean, head: string, options: Options, canvas: string): Array<Drawable> => {
  const circle = (offset: number, scale: number, fill: string): Array<Drawable> => {
    const p = arrowheadPoints(item, shape, start, "circle", offset)
    const { strokeLineDash: _, ...plain } = options
    return p === null ? [] : [generator.circle(p[0]!, p[1]!, p[2]! * scale, {
      ...plain, fill, fillStyle: "solid", disableMultiStroke: true, roughness: Math.min(0.5, options.roughness ?? 0)
    })]
  }
  const lines = (): Options => {
    const { strokeLineDash: _, ...plain } = options
    return { ...plain, roughness: Math.min(1, options.roughness ?? 0), ...(item.strokeStyle === "dotted" ? { strokeLineDash: [1.5, 4 + item.strokeWidth] } : {}) }
  }
  const bar = (offset: number): Array<Drawable> => {
    const p = arrowheadPoints(item, shape, start, "cardinality_one", offset)
    return p === null ? [] : [generator.line(p[2]!, p[3]!, p[4]!, p[5]!, lines())]
  }
  const toTip = (name: string): Array<Drawable> => {
    const p = arrowheadPoints(item, shape, start, name)
    return p === null ? [] : [generator.line(p[2]!, p[3]!, p[0]!, p[1]!, lines()), generator.line(p[4]!, p[5]!, p[0]!, p[1]!, lines())]
  }
  switch (head) {
    case "circle":
      return circle(0, 1, item.stroke)
    case "circle_outline":
      return circle(0, 1, canvas)
    case "cardinality_one":
      return bar(0)
    case "cardinality_many":
      return toTip(head)
    case "cardinality_one_or_many":
      return [...toTip("cardinality_many"), ...bar(-0.25)]
    case "cardinality_exactly_one":
      return [...bar(-0.5), ...bar(0)]
    case "cardinality_zero_or_one":
      return [...circle(1.5, 0.8, canvas), ...bar(-0.5)]
    case "cardinality_zero_or_many":
      return [...toTip("cardinality_many"), ...circle(1.5, 0.8, canvas)]
    case "triangle":
    case "triangle_outline":
    case "diamond":
    case "diamond_outline": {
      const p = arrowheadPoints(item, shape, start, head)
      if (p === null) return []
      const { strokeLineDash: _, ...plain } = options
      const corners: Array<P> = []
      for (let i = 0; i < p.length; i += 2) corners.push([p[i]!, p[i + 1]!])
      return [generator.polygon(corners, {
        ...plain, fill: head.endsWith("_outline") ? canvas : item.stroke, fillStyle: "solid", disableMultiStroke: true, preserveVertices: true,
        roughness: Math.min(1, options.roughness ?? 0)
      })]
    }
    default:
      return toTip(head)
  }
}

const isHorizontal = (to: Point, from: Point): boolean => {
  const x = to[0] - from[0]
  const y = Math.abs(to[1] - from[1])
  return x > y || x <= -y
}

const elbowPath = (points: ReadonlyArray<Point>, radius: number): string => {
  const d = [`M ${points[0]![0]} ${points[0]![1]}`]
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i]!
    const prev = points[i - 1]!
    const next = points[i + 1]!
    const corner = Math.min(radius, distance(points[i]!, next) / 2, distance(points[i]!, prev) / 2)
    const toward = (other: Point, horizontal: boolean): string =>
      horizontal ? `${other[0] < x ? x - corner : x + corner} ${y}` : `${x} ${other[1] < y ? y - corner : y + corner}`
    d.push(`L ${toward(prev, isHorizontal(points[i]!, prev))}`)
    d.push(`Q ${x} ${y}, ${toward(next, isHorizontal(next, points[i]!))}`)
  }
  const last = points[points.length - 1]!
  d.push(`L ${last[0]} ${last[1]}`)
  return d.join(" ")
}

const segmentDistance = (p: Point, a: Point, b: Point): number => {
  const l2 = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2
  if (l2 === 0) return distance(p, a)
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / l2))
  return distance(p, [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])])
}

/** Ramer-Douglas-Peucker, as in points-on-curve. */
const simplify = (points: ReadonlyArray<Point>, epsilon: number): Array<P> => {
  const kept = new Set([0, points.length - 1])
  const todo: Array<P> = [[0, points.length - 1]]
  for (let span = todo.pop(); span !== undefined; span = todo.pop()) {
    const [from, to] = span
    let max = 0
    let at = from
    for (let i = from + 1; i < to; i++) {
      const d = segmentDistance(points[i]!, points[from]!, points[to]!)
      if (d > max) {
        max = d
        at = i
      }
    }
    if (max > epsilon) {
      kept.add(at)
      todo.push([from, at], [at, to])
    }
  }
  return [...kept].sort((a, b) => a - b).map((i) => [points[i]![0], points[i]![1]])
}

/** The rough strokes of an element, in its own coordinates. `canvas` fills the outlined arrowheads. */
export const shapesOf = (item: Item, canvas: string): Array<Drawable> => {
  const { height: h, width: w } = item
  switch (item.type) {
    case "iframe":
    case "embeddable":
    case "rectangle": {
      if (item.roundness === null) return [generator.rectangle(0, 0, w, h, optionsOf(item))]
      const r = cornerRadius(Math.min(w, h), item)
      return [generator.path(
        `M ${r} 0 L ${w - r} 0 Q ${w} 0, ${w} ${r} L ${w} ${h - r} Q ${w} ${h}, ${w - r} ${h} L ${r} ${h} Q 0 ${h}, 0 ${h - r} L 0 ${r} Q 0 0, ${r} 0`,
        optionsOf(item, true)
      )]
    }
    case "diamond": {
      const corners = diamondPoints(item)
      if (item.roundness === null) return [generator.polygon([...corners], optionsOf(item))]
      const [[tx, ty], [rx, ry], [bx, by], [lx, ly]] = corners as [P, P, P, P]
      const v = cornerRadius(Math.abs(tx - lx), item)
      const u = cornerRadius(Math.abs(ry - ty), item)
      return [generator.path(
        `M ${tx + v} ${ty + u} L ${rx - v} ${ry - u} C ${rx} ${ry}, ${rx} ${ry}, ${rx - v} ${ry + u} ` +
          `L ${bx + v} ${by - u} C ${bx} ${by}, ${bx} ${by}, ${bx - v} ${by - u} ` +
          `L ${lx + v} ${ly + u} C ${lx} ${ly}, ${lx} ${ly}, ${lx + v} ${ly - u} ` +
          `L ${tx - v} ${ty + u} C ${tx} ${ty}, ${tx} ${ty}, ${tx + v} ${ty + u}`,
        optionsOf(item, true)
      )]
    }
    case "ellipse":
      return [item.arc === null
        ? generator.ellipse(w / 2, h / 2, w, h, optionsOf(item))
        : generator.arc(w / 2, h / 2, w, h, item.arc.start, item.arc.start + item.arc.sweep, true, optionsOf(item))]
    case "line":
    case "arrow": {
      const options = optionsOf(item)
      const points = item.points.map((p): P => [p[0], p[1]])
      const shape = item.elbowed && item.type === "arrow"
        ? generator.path(elbowPath(points, 16), optionsOf(item, true))
        : item.roundness !== null
        ? generator.curve(points, options)
        : options.fill !== undefined
        ? generator.polygon(points, options)
        : generator.linearPath(points, options)
      return [
        shape,
        ...(item.startArrowhead === null ? [] : arrowhead(item, shape, true, item.startArrowhead, options, canvas)),
        ...(item.endArrowhead === null ? [] : arrowhead(item, shape, false, item.endArrowhead, options, canvas))
      ]
    }
    case "freedraw":
      return isLoop(item.points)
        ? [generator.curve(simplify(item.points, 0.75), { ...optionsOf(item), stroke: "none" })]
        : []
    default:
      return []
  }
}

export const pathData = (ops: ReadonlyArray<Op>): string => generator.opsToPath({ type: "path", ops: [...ops] }, 2)

const round = (n: number): string => String(Math.round(n * 100) / 100)

export const freedrawPath = (item: Item): string => {
  const input = item.simulatePressure
    ? item.points.map((p) => [p[0], p[1]])
    : item.points.map((p, i) => [p[0], p[1], item.pressures[i] ?? 0.5])
  const outline = getStroke(input, {
    simulatePressure: item.simulatePressure && !item.evenWidth,
    size: item.strokeWidth * (item.evenWidth ? 2.8 : 4.25),
    thinning: item.evenWidth ? 0 : 0.6,
    smoothing: 0.5,
    streamline: item.streamline,
    easing: (t) => Math.sin((t * Math.PI) / 2),
    last: true
  })
  if (outline.length === 0) return ""
  const pair = (x: number, y: number): string => `${round(x)},${round(y)}`
  const d = [`M ${pair(outline[0]![0]!, outline[0]![1]!)} Q`]
  outline.forEach((p, i) => {
    const next = outline[(i + 1) % outline.length]!
    d.push(pair(p[0]!, p[1]!), pair((p[0]! + next[0]!) / 2, (p[1]! + next[1]!) / 2))
  })
  d.push(`L ${pair(outline[0]![0]!, outline[0]![1]!)} Z`)
  return d.join(" ")
}

/** The outline of a sticky note, or of its shadow. */
export const notePath = (item: Item, shadow: boolean): string => {
  const { height: h, width: w } = item
  const amount = Math.min([0, 1.5, 8][Math.min(2, Math.round(item.roughness))]!, Math.min(w, h) * 0.012)
  const random = new Random(item.seed + (shadow ? 1 : 0))
  const off = shadow ? 3 : 0
  const shake = () => (amount === 0 ? 0 : (random.next() * 2 - 1) * amount)
  const corners = ([[0, 0], [w, 0], [w, h], [0, h]] as const).map(([x, y]): P => [x + off + shake(), y + off + shake()])
  const radius = item.roundness === null ? 0 : Math.min(Math.min(w, h) * 0.04, 16)
  const toward = (from: P, to: P): string => {
    const share = Math.min(1, radius / (distance(from, to) || 1))
    return `${round(from[0] + (to[0] - from[0]) * share)} ${round(from[1] + (to[1] - from[1]) * share)}`
  }
  const sides = corners.map((corner, i) => {
    const before = corners[(i + 3) % 4]!
    const after = corners[(i + 1) % 4]!
    return `${i === 0 ? "M" : "L"} ${toward(corner, before)} Q ${round(corner[0])} ${round(corner[1])} ${toward(corner, after)}`
  })
  return `${sides.join(" ")} Z`
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
/** The date the editor writes at the bottom of a note. The names of the months are its own, whatever the language. */
export const noteDate = (item: Item): string => {
  if (item.created === null || item.width < 75 || item.height < 75) return ""
  const date = new Date(item.created)
  const day = `${date.getDate()} ${MONTHS[date.getMonth()]}`
  return item.width < 112 || date.getFullYear() === new Date().getFullYear() ? day : `${day} ${date.getFullYear()}`
}

const solve = (p0: number, p1: number, p2: number, p3: number): Array<number> => {
  const a = 3 * (p1 - p0) - 6 * (p2 - p1) + 3 * (p3 - p2)
  const b = 6 * (p2 - p1) - 6 * (p1 - p0)
  const c = 3 * (p1 - p0)
  const root = b * b - 4 * a * c
  if (root < 0) return []
  const ts = a === 0 ? [-c / b] : [(-b + Math.sqrt(root)) / (2 * a), (-b - Math.sqrt(root)) / (2 * a)]
  return ts.filter((t) => t >= 0 && t <= 1).map((t) =>
    (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3
  )
}

const boundsOfPoints = (points: Iterable<Point>): Four => {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const [x, y] of points) {
    x0 = Math.min(x0, x)
    y0 = Math.min(y0, y)
    x1 = Math.max(x1, x)
    y1 = Math.max(y1, y)
  }
  return [x0, y0, x1, y1]
}

const boundsOfCurve = (ops: ReadonlyArray<Op>, map: (p: Point) => Point): Four => {
  const extremes: Array<Point> = []
  let from: Point = [0, 0]
  for (const { data, op } of ops) {
    if (op === "move") from = map([data[0]!, data[1]!])
    if (op !== "bcurveTo") continue
    const a = map([data[0]!, data[1]!])
    const b = map([data[2]!, data[3]!])
    const to = map([data[4]!, data[5]!])
    extremes.push(from, to)
    for (const x of solve(from[0], a[0], b[0], to[0])) extremes.push([x, from[1]])
    for (const y of solve(from[1], a[1], b[1], to[1])) extremes.push([from[0], y])
    from = to
  }
  return boundsOfPoints(extremes)
}

/** Box of the element before its rotation, in scene coordinates. The rotation is around its center. */
export const flatBounds = (item: Item, shapes: ReadonlyArray<Drawable>): Four => {
  const at = (p: Point): Point => [p[0] + item.x, p[1] + item.y]
  if (item.points.length === 0) return [item.x, item.y, item.x + item.width, item.y + item.height]
  if (item.type !== "freedraw" && item.points.length > 1) {
    const box = boundsOfCurve(curveOps(shapes[0]), at)
    if (box.every(Number.isFinite)) return box
  }
  return boundsOfPoints(item.points.map(at))
}

export const turnedBounds = (item: Item, shapes: ReadonlyArray<Drawable>, flat: Four): Four => {
  const [x0, y0, x1, y1] = flat
  if (item.angle === 0) return flat
  const center: Point = [(x0 + x1) / 2, (y0 + y1) / 2]
  const turn = (p: Point): Point => rotate(p, center, item.angle)
  if (item.type === "freedraw") return boundsOfPoints(item.points.map((p) => turn([p[0] + item.x, p[1] + item.y])))
  if (item.type === "line" || item.type === "arrow") {
    const box = boundsOfCurve(curveOps(shapes[0]), (p) => turn([p[0] + item.x, p[1] + item.y]))
    if (box.every(Number.isFinite)) return box
  }
  if (item.type === "ellipse") {
    const w = Math.hypot(((x1 - x0) / 2) * Math.cos(item.angle), ((y1 - y0) / 2) * Math.sin(item.angle))
    const h = Math.hypot(((y1 - y0) / 2) * Math.cos(item.angle), ((x1 - x0) / 2) * Math.sin(item.angle))
    return [center[0] - w, center[1] - h, center[0] + w, center[1] + h]
  }
  const corners: ReadonlyArray<Point> = item.type === "diamond"
    ? [[center[0], y0], [x1, center[1]], [center[0], y1], [x0, center[1]]]
    : [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
  return boundsOfPoints(corners.map(turn))
}

/** Middle of the curved segment that ends at `end`, measured along the curve. */
const curveMiddle = (shape: Drawable | undefined, end: Point): Point | null => {
  let best: readonly [Point, Point, Point, Point] | null = null
  let nearest = Infinity
  let from: Point = [0, 0]
  for (const { data, op } of curveOps(shape)) {
    if (op === "move") from = [data[0]!, data[1]!]
    if (op !== "bcurveTo") continue
    const to: Point = [data[4]!, data[5]!]
    const d = distance(to, end)
    if (d < nearest) {
      nearest = d
      best = [from, [data[0]!, data[1]!], [data[2]!, data[3]!], to]
    }
    from = to
  }
  if (best === null) return null
  const [a, b, c, d] = best
  const on = (t: number): Point => {
    const f = (i: 0 | 1) => (1 - t) ** 3 * a[i] + 3 * t * (1 - t) ** 2 * b[i] + 3 * t ** 2 * (1 - t) * c[i] + t ** 3 * d[i]
    return [f(0), f(1)]
  }
  const steps = 20
  const lengths = [0]
  for (let i = 1; i <= steps; i++) lengths.push(lengths[i - 1]! + distance(on((i - 1) / steps), on(i / steps)))
  const half = lengths[steps]! / 2
  const i = Math.max(1, lengths.findIndex((l) => l >= half))
  const span = lengths[i]! - lengths[i - 1]!
  return on((i - 1 + (span === 0 ? 0 : (half - lengths[i - 1]!) / span)) / steps)
}

/** Center of the label of an arrow, in scene coordinates. */
export const labelCenter = (arrow: Item, shapes: ReadonlyArray<Drawable>, flat: Four): Point | null => {
  const { points } = arrow
  if (points.length < 2) return null
  const half = Math.floor(points.length / 2)
  const a = points[half - 1]!
  const b = points[half]!
  const middle: Point = points.length % 2 === 1
    ? b
    : (points.length > 2 && arrow.roundness !== null ? curveMiddle(shapes[0], b) : null) ?? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  return rotate([middle[0] + arrow.x, middle[1] + arrow.y], [(flat[0] + flat[2]) / 2, (flat[1] + flat[3]) / 2], arrow.angle)
}
