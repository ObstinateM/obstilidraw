import type { Drawable } from "roughjs/bin/core"
import type { Element } from "../../shared/Domain.ts"
import { alive, type Box, byIndex } from "../../shared/elements.ts"
import { baseline, type Face, family, type Fonts, HELVETICA } from "./fonts.ts"
import { color, isTransparent, type Item, itemOf } from "./item.ts"
import { cornerRadius, flatBounds, type Four, freedrawPath, labelCenter, noteDate, notePath, pathData, shapesOf, turnedBounds } from "./shapes.ts"

export interface RenderInput {
  readonly elements: ReadonlyArray<Element>
  /** Any CSS colour, "transparent" included. White by default. */
  readonly background?: string
  readonly files?: ReadonlyMap<string, { readonly mime: string; readonly data: Uint8Array }>
  /** Region to draw, in scene coordinates. Everything plus `padding` by default. */
  readonly box?: Box
  readonly padding?: number
  /** Ids of the elements to mark in yellow. */
  readonly highlight?: ReadonlyArray<string>
  /** Id of a frame: draws what is inside it and nothing else. Wins over `box`. */
  readonly frame?: string
  readonly dark?: boolean
}

interface Placed {
  readonly item: Item
  readonly shapes: ReadonlyArray<Drawable>
  /** Before the rotation. */
  readonly flat: Four
  readonly turned: Four
}

interface Node extends Placed {
  readonly label: Placed | null
  readonly frame: Item | null
}

export interface Scene {
  readonly nodes: ReadonlyArray<Node>
  readonly box: Box
  readonly background: string
  readonly dark: boolean
  readonly outlines: boolean
  readonly highlight: ReadonlySet<string>
  readonly files: NonNullable<RenderInput["files"]>
}

const EMPTY: Box = { x: 0, y: 0, width: 640, height: 480 }
const NAME = { fontSize: 14, height: 17.5, gap: 3 }
const BIG = 1e8

const isFrame = (item: Item): boolean => item.type === "frame" || item.type === "magicframe"
const isEmbed = (item: Item): boolean => item.type === "embeddable" || item.type === "iframe"

/** With the room its strokes take, so that skipping the clip changes nothing. */
const isInside = (node: Node, frame: Item): boolean =>
  [node, node.label].every((part) => {
    if (part === null) return true
    const [x0, y0, x1, y1] = part.turned
    const margin = 4 + part.item.strokeWidth * 3
    return x0 - margin >= frame.x && y0 - margin >= frame.y && x1 + margin <= frame.x + frame.width && y1 + margin <= frame.y + frame.height
  })

const attempt = <A>(f: () => A): A | null => {
  try {
    return f()
  } catch {
    return null
  }
}

/** Same defaults as the editor for boxes that show a web page. */
const embedColors = (item: Item): Item => {
  if (!isEmbed(item)) return item
  if (isTransparent(item.background) && isTransparent(item.stroke)) {
    return { ...item, roughness: 0, background: "#d3d3d3", fillStyle: "solid" }
  }
  if (item.type === "embeddable") return item
  return {
    ...item,
    stroke: isTransparent(item.stroke) ? "#000000" : item.stroke,
    background: isTransparent(item.background) ? "#f4f4f6" : item.background
  }
}

/** A cheap test, larger than the truth because curves overshoot their points. */
const isNear = (item: Item, box: Box): boolean => {
  const [x0, y0, x1, y1] = item.points.length > 0
    ? flatBounds({ ...item, type: "freedraw" }, [])
    : [item.x, item.y, item.x + item.width, item.y + item.height]
  const reach = Math.hypot(x1 - x0, y1 - y0) * 0.75 + item.strokeWidth * 5 + 50
  const x = (x0 + x1) / 2
  const y = (y0 + y1) / 2
  return x + reach >= box.x && x - reach <= box.x + box.width && y + reach >= box.y && y - reach <= box.y + box.height
}

const place = (item: Item, canvas: string): Placed | null =>
  attempt(() => {
    const shapes = shapesOf(embedColors(item), canvas)
    const flat = flatBounds(item, shapes)
    return { item, shapes, flat, turned: turnedBounds(item, shapes, flat) }
  })

const validBox = (box: Box | undefined): Box | null =>
  box !== undefined && [box.x, box.y, box.width, box.height].every((n) => Number.isFinite(n) && Math.abs(n) <= BIG) &&
    box.width > 0 && box.height > 0
    ? box
    : null

/** Checks the input, orders it and computes every shape. Never throws on a bad element. */
export const layout = (input: RenderInput): Scene => {
  const background = color(input.background, "#ffffff")
  const living = alive(input.elements.filter((e) => typeof e === "object" && e !== null))
  // Without an index the only order known is the one of the list.
  const ordered = living.every((e) => typeof e["index"] === "string") ? living.sort(byIndex) : living
  const items = new Map<string, Item>()
  for (const e of ordered) {
    const item = attempt(() => itemOf(e))
    if (item !== null) items.set(item.id, item)
  }

  const asked = input.frame === undefined ? undefined : items.get(input.frame)
  const target = asked !== undefined && isFrame(asked) ? asked : null
  const region = validBox(target ?? undefined) ?? validBox(input.box)

  const labels = new Map<string, Item>()
  for (const item of items.values()) {
    if (item.type === "text" && item.containerId !== null && items.has(item.containerId)) labels.set(item.containerId, item)
  }
  const frameOf = (item: Item): Item | null => {
    const frame = item.frameId === null ? undefined : items.get(item.frameId)
    return frame !== undefined && isFrame(frame) ? frame : null
  }

  const nodes: Array<Node> = []
  const first = [...items.values()]
  for (const item of [...first.filter((i) => !isEmbed(i)), ...first.filter(isEmbed)]) {
    if (item.type === "text" && item.containerId !== null && items.has(item.containerId)) continue
    const frame = frameOf(item)
    if (target !== null && (isFrame(item) || (frame !== null && frame !== target))) continue
    const text = labels.get(item.id)
    if (region !== null && !isNear(item, region) && (text === undefined || !isNear(text, region))) continue
    const placed = place(item, background)
    if (placed === null) continue
    let label = text === undefined ? null : place(text, background)
    if (label !== null && item.type === "arrow") {
      const center = labelCenter(item, placed.shapes, placed.flat)
      label = center === null
        ? null
        : place({ ...label.item, x: center[0] - label.item.width / 2, y: center[1] - label.item.height / 2 }, background)
    }
    nodes.push({ ...placed, label, frame: target === null ? frame : null })
  }

  const around = (): Box => {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
    for (const node of nodes) {
      if (node.frame !== null) continue
      for (const part of [node, node.label]) {
        if (part === null) continue
        x0 = Math.min(x0, part.turned[0])
        y0 = Math.min(y0, part.turned[1] - (isFrame(part.item) ? NAME.gap + NAME.height : 0))
        x1 = Math.max(x1, part.turned[2])
        y1 = Math.max(y1, part.turned[3])
      }
    }
    if (!(x0 <= x1 && y0 <= y1)) return EMPTY
    const padding = Number.isFinite(input.padding) ? Math.min(10_000, Math.max(0, input.padding!)) : 24
    return {
      x: x0 - padding,
      y: y0 - padding,
      width: Math.max(1, x1 - x0 + padding * 2),
      height: Math.max(1, y1 - y0 + padding * 2)
    }
  }

  // A clipped group far from the view is what makes resvg abort, on top of being useless.
  const visible = ({ item, turned: [x0, y0, x1, y1] }: Placed, { height, width, x, y }: Box): boolean => {
    const margin = 30 + item.strokeWidth * 3
    return x1 + margin >= x && x0 - margin <= x + width && y1 + margin >= y && y0 - margin <= y + height
  }

  return {
    nodes: region === null
      ? nodes
      : nodes.filter((node) => visible(node, region) || (node.label !== null && visible(node.label, region))),
    box: region === null ? around() : { x: region.x, y: region.y, width: region.width, height: region.height },
    background,
    dark: input.dark === true,
    outlines: target === null,
    highlight: new Set(input.highlight),
    files: input.files ?? new Map()
  }
}

const frameName = (item: Item): string => item.name ?? (item.type === "frame" ? "Frame" : "AI Frame")
const embedLabel = (item: Item): string =>
  item.type === "iframe" ? "IFrame element" : item.link === "" ? "Empty Web-Embed" : item.link.slice(0, 500)

/** What has to be written, to know which fonts to load. */
export function* textsOf(scene: Scene): Generator<{ text: string; font: number }> {
  for (const { item, label } of scene.nodes) {
    if (item.type === "text") yield item
    else if (isFrame(item) && scene.outlines) yield { text: frameName(item), font: HELVETICA }
    else if (isEmbed(item)) yield { text: embedLabel(item), font: HELVETICA }
    else if (item.type === "stickynote") yield { text: noteDate(item), font: HELVETICA }
    if (label !== null) yield label.item
  }
}

const xml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const n = (v: number): string => String(Math.round(v * 1000) / 1000)

// biome-ignore lint/suspicious/noMisleadingCharacterClass: these are ranges of code points, as in the editor.
const RTL = /^[^A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02B8\u0300-\u0590\u0800-\u1FFF\u2C00-\uFB1C\uFDFE-\uFE6F\uFEFD-\uFFFF]*[\u0591-\u07FF\uFB1D-\uFDFD\uFE70-\uFEFC]/

const IMAGE_MIMES = /^image\/(png|jpeg|gif|webp|svg\+xml|bmp|avif|x-icon|jfif)$/
/** Formats resvg can decode, judged on the content because the declared type may lie. */
const decodes = (data: Uint8Array, mode: Mode): boolean => {
  if (mode === "web" || pixelsOf(data) !== null) return true
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  return mode === "raster" && /<(\?xml|svg|!--|!DOCTYPE)/i.test(bytes.toString("latin1", 0, 1024)) &&
    // resvg follows an address to any file of this machine, and entities can grow without end.
    !/feImage|<!ENTITY|href\s*=\s*["'](?!\s*(#|data:))/i.test(bytes.toString("latin1"))
}

/** All the images of a drawing together. A few kilobytes can declare gigabytes of pixels. */
const MAX_PIXELS = 100_000_000

/** Pixels announced by a PNG, a JPEG or a GIF, or null for anything else. */
const pixelsOf = (data: Uint8Array): number | null => {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const u32 = (at: number) => (at + 4 <= data.length ? view.getUint32(at) : 0)
  if (u32(0) === 0x89504e47) return u32(16) * u32(20)
  if (u32(0) === 0x47494638) return data.length < 10 ? 0 : view.getUint16(6, true) * view.getUint16(8, true)
  if (u32(0) >>> 8 !== 0xffd8ff) return null
  for (let at = 2; at + 9 <= data.length;) {
    if (data[at] !== 0xff) return Infinity
    const kind = data[at + 1]!
    if (kind === 0xff) at++
    else if (kind >= 0xc0 && kind <= 0xcf && kind !== 0xc4 && kind !== 0xc8 && kind !== 0xcc) return view.getUint16(at + 5) * view.getUint16(at + 7)
    else at += 2 + view.getUint16(at + 2)
  }
  return Infinity
}

const PICTURE =
  "M464 448H48c-26.51 0-48-21.49-48-48V112c0-26.51 21.49-48 48-48h416c26.51 0 48 21.49 48 48v288c0 26.51-21.49 48-48 48zM112 120c-30.928 0-56 25.072-56 56s25.072 56 56 56 56-25.072 56-56-25.072-56-56-56zM64 384h384V272l-87.515-87.515c-4.686-4.686-12.284-4.686-16.971 0L208 320l-55.515-55.515c-4.686-4.686-12.284-4.686-16.971 0L64 336v48z"

export interface Drawing {
  readonly body: string
  readonly defs: string
  /** The characters taken from each font file. */
  readonly used: ReadonlyMap<Face, ReadonlySet<number>>
}

/**
 * "web" writes for browsers. "raster" writes for resvg: the text names the exact font files
 * and only the image formats it decodes are kept. "plain" also gives up on what makes resvg
 * work in layers (clips, blending, SVG images), for the drawings it cannot survive.
 */
export type Mode = "web" | "raster" | "plain"

/** Writes the scene as SVG, its origin at the corner of the box. */
export const draw = (scene: Scene, fonts: Fonts, mode: Mode): Drawing => {
  const raster = mode !== "web"
  const { box } = scene
  const defs: Array<string> = []
  const used = new Map<Face, Set<number>>()
  const clips = new Map<string, string>()
  const images = new Map<string, string>()
  let pixels = 0
  const counted = new Map<string, boolean>()
  const tooLarge = (key: string, data: Uint8Array): boolean => {
    if (mode === "web") return false
    const known = counted.get(key)
    if (known !== undefined) return known
    const more = pixelsOf(data) ?? 0
    const refused = pixels + more > MAX_PIXELS
    if (!refused) pixels += more
    counted.set(key, refused)
    return refused
  }
  let ids = 0
  const define = (make: (id: string) => string): string => {
    const id = `obstilidraw-${++ids}`
    defs.push(make(id))
    return id
  }

  const transform = (item: Item, flat: Four): string => {
    const turn = item.angle === 0
      ? ""
      : ` rotate(${n((item.angle * 180) / Math.PI)} ${n((flat[0] + flat[2]) / 2 - item.x)} ${n((flat[1] + flat[3]) / 2 - item.y)})`
    return `transform="translate(${n(item.x - box.x)} ${n(item.y - box.y)})${turn}"`
  }
  const fade = (opacity: number): string => (opacity === 1 ? "" : ` fill-opacity="${n(opacity)}" stroke-opacity="${n(opacity)}"`)

  const line = (text: string, x: number, y: number, item: Pick<Item, "font" | "fontSize" | "textAlign">, fill: string): string => {
    const runs = fonts.runs(text, item.font)
    if (text.trim() === "" || runs.length === 0) return ""
    for (const run of runs) {
      const seen = used.get(run.face) ?? new Set<number>()
      for (const c of run.text) seen.add(c.codePointAt(0)!)
      used.set(run.face, seen)
    }
    const side = item.textAlign === "center" ? "middle" : item.textAlign === "right" ? "end" : "start"
    const common = `y="${n(y)}" font-size="${n(item.fontSize)}" fill="${xml(fill)}" xml:space="preserve"`
    const [only] = runs
    if (raster && runs.length === 1) {
      return `<text x="${n(x)}" ${common} text-anchor="${side}" font-family="${only!.face.name}">${xml(only!.text)}</text>`
    }
    if (raster) {
      // resvg shapes a whole line with every font it names and mixes them up, hence one text per run.
      const widths = runs.map((r) => fonts.width(r) * item.fontSize)
      const total = widths.reduce((a, b) => a + b, 0)
      let at = side === "middle" ? x - total / 2 : side === "end" ? x - total : x
      return runs.map((r, i) => {
        const left = at
        at += widths[i]!
        return `<text x="${n(left)}" ${common} font-family="${r.face.name}">${xml(r.text)}</text>`
      }).join("")
    }
    // In a right to left line, "start" is the right side.
    const rtl = RTL.test(text)
    const anchor = rtl && side !== "middle" ? (side === "start" ? "end" : "start") : side
    const own = family(item.font).css
    const families = [...new Set([own, ...runs.map((r) => r.face.css)])].map((f) => `'${f}'`).join(", ")
    return `<text x="${n(x)}" ${common} text-anchor="${anchor}" font-family="${families}, sans-serif" style="white-space:pre"${rtl ? ` direction="rtl"` : ""}>${xml(runs.map((r) => r.text).join(""))}</text>`
  }

  const text = ({ flat, item }: Placed): string => {
    const height = item.fontSize * item.lineHeight
    const top = baseline(item.font, item.fontSize, height)
    const x = item.textAlign === "center" ? item.width / 2 : item.textAlign === "right" ? item.width : 0
    const lines = item.text.split("\n").map((t, i) => line(t, x, i * height + top, item, item.stroke)).join("")
    return lines === "" ? "" : `<g ${transform(item, flat)}${fade(item.opacity)}>${lines}</g>`
  }

  const strokes = ({ flat, item, shapes }: Placed): string => {
    const paths: Array<string> = []
    for (const { options: o, sets, shape } of shapes) {
      for (const set of sets) {
        const d = pathData(set.ops)
        if (d === "" || /NaN|Infinity/.test(d)) continue
        if (set.type === "fillPath") {
          const rule = shape === "curve" || shape === "polygon" ? ` fill-rule="evenodd"` : ""
          paths.push(`<path d="${d}" fill="${xml(o.fill ?? "none")}"${rule}/>`)
        } else if (set.type === "fillSketch") {
          paths.push(`<path d="${d}" fill="none" stroke="${xml(o.fill ?? "none")}" stroke-width="${n(o.fillWeight)}"/>`)
        } else {
          const dash = o.strokeLineDash === undefined ? "" : ` stroke-dasharray="${o.strokeLineDash.map(n).join(" ")}"`
          paths.push(`<path d="${d}" fill="none" stroke="${xml(o.stroke)}" stroke-width="${n(o.strokeWidth)}"${dash}/>`)
        }
      }
    }
    if (item.type === "freedraw") {
      const d = freedrawPath(item)
      if (d !== "" && !/NaN|Infinity/.test(d)) paths.push(`<path d="${d}" fill="${xml(item.stroke)}"/>`)
    }
    return paths.length === 0
      ? ""
      : `<g ${transform(item, flat)} stroke-linecap="round" stroke-linejoin="round"${fade(item.opacity)}>${paths.join("")}</g>`
  }

  const note = ({ flat, item }: Placed): string => {
    const path = notePath(item, false)
    const date = noteDate(item)
    return `<g ${transform(item, flat)}${item.opacity === 1 ? "" : ` opacity="${n(item.opacity)}"`}>` +
      `<path d="${notePath(item, true)}" fill="#000" fill-opacity="0.16"/>` +
      `<path d="${path}" fill="${xml(item.background)}" stroke="#000" stroke-opacity="0.08" stroke-width="0.5"/>` +
      (date === "" ? "" : line(date, item.width - 16, item.height - 14, { font: HELVETICA, fontSize: 12, textAlign: "right" }, item.stroke)) +
      "</g>"
  }

  const embed = (placed: Placed): string => {
    const { flat, item } = placed
    const content = embedLabel(item)
    const { height, width } = item
    if (width < 30 || height < 5) return strokes(placed)
    const fontSize = Math.max(Math.min(width / 2, width / content.length), width / 30)
    const lines = [""]
    for (const char of content) {
      const last = lines[lines.length - 1]!
      if (last !== "" && fonts.measure(last + char, HELVETICA, fontSize) > width - 20) lines.push(char)
      else lines[lines.length - 1] = last + char
    }
    const step = fontSize * family(HELVETICA).metrics.lineHeight
    const top = height / 2 - (step * lines.length) / 2 + baseline(HELVETICA, fontSize, step)
    const fill = isTransparent(item.stroke) ? "#000000" : item.stroke
    const written = lines.map((t, i) => line(t, width / 2, top + i * step, { font: HELVETICA, fontSize, textAlign: "center" }, fill))
    return `${strokes(placed)}<g ${transform(item, flat)}>${written.join("")}</g>`
  }

  const image = ({ flat, item }: Placed): string => {
    const { height: h, width: w } = item
    if (w === 0 || h === 0) return ""
    const file = item.fileId === null ? undefined : scene.files.get(item.fileId)
    const mime = file?.mime.toLowerCase() ?? ""
    const opacity = item.opacity === 1 ? "" : ` opacity="${n(item.opacity)}"`
    if (file === undefined || !IMAGE_MIMES.test(mime) || !decodes(file.data, mode) || tooLarge(`${item.fileId}`, file.data)) {
      const size = Math.min(Math.min(w, h) * 0.4, 100)
      return `<g ${transform(item, flat)}${opacity}><rect width="${n(w)}" height="${n(h)}" fill="#e7e7e7"/>` +
        `<path transform="translate(${n((w - size) / 2)} ${n((h - size) / 2)}) scale(${size / 512})" fill="#888" d="${PICTURE}"/></g>`
    }
    const { crop } = item
    const fullWidth = crop === null ? w : (w * crop.naturalWidth) / crop.width
    const fullHeight = crop === null ? h : (h * crop.naturalHeight) / crop.height
    const key = `${item.fileId} ${n(fullWidth)} ${n(fullHeight)}`
    const id = images.get(key) ?? define((id) =>
      `<image id="${id}" width="${n(fullWidth)}" height="${n(fullHeight)}" preserveAspectRatio="none" href="data:${mime};base64,${Buffer.from(file.data).toString("base64")}"/>`
    )
    images.set(key, id)
    const x = crop === null ? 0 : (crop.x * w) / crop.width
    const y = crop === null ? 0 : (crop.y * h) / crop.height
    const radius = cornerRadius(Math.min(w, h), item)
    const clip = (crop === null && radius === 0) || mode === "plain"
      ? ""
      : ` clip-path="url(#${define((id) => `<clipPath id="${id}"><rect width="${n(w)}" height="${n(h)}" rx="${n(radius)}"/></clipPath>`)})"`
    const [sx, sy] = item.scale
    const flip = sx === 1 && sy === 1 ? "" : ` transform="translate(${n(sx < 0 ? w : 0)} ${n(sy < 0 ? h : 0)}) scale(${sx} ${sy})"`
    const filter = scene.dark && mime !== "image/svg+xml" ? ` filter="invert(100%) hue-rotate(180deg) saturate(1.25)"` : ""
    return `<g ${transform(item, flat)}${opacity}><g${flip}><g${clip}><use href="#${id}" x="${n(-x)}" y="${n(-y)}"${filter}/></g></g></g>`
  }

  const frame = ({ flat, item }: Placed): string => {
    if (!scene.outlines) return ""
    const full = frameName(item)
    const fits = (s: string) => fonts.measure(s, HELVETICA, NAME.fontSize) <= item.width
    let name = full
    if (!fits(full)) {
      const chars = [...full].slice(0, 200)
      while (chars.length > 0 && !fits(`${chars.join("")}...`)) chars.pop()
      name = chars.length === 0 ? full : `${chars.join("")}...`
    }
    const y = baseline(HELVETICA, NAME.fontSize, NAME.height) - NAME.gap - NAME.height
    return `<g ${transform(item, flat)}>` +
      line(name, 0, y, { font: HELVETICA, fontSize: NAME.fontSize, textAlign: "left" }, scene.dark ? "#7a7a7a" : "#999999") +
      `<rect width="${n(item.width)}" height="${n(item.height)}" rx="8" fill="none" stroke="#bbb" stroke-width="2"/></g>`
  }

  const one = (placed: Placed): string => {
    const { item } = placed
    if (isFrame(item)) return frame(placed)
    if (isEmbed(item)) return embed(placed)
    if (item.type === "text") return text(placed)
    if (item.type === "image") return image(placed)
    if (item.type === "stickynote") return note(placed)
    return strokes(placed)
  }

  const frameClip = (item: Item): string => {
    const known = clips.get(item.id)
    if (known !== undefined) return known
    const id = define((id) =>
      `<clipPath id="${id}"><rect x="${n(item.x - box.x)}" y="${n(item.y - box.y)}" width="${n(item.width)}" height="${n(item.height)}" rx="8"/></clipPath>`
    )
    clips.set(item.id, id)
    return id
  }

  /** The line of an arrow stops where its label is. */
  const gap = (arrow: string, { item }: Placed): string => {
    if (mode === "plain") return arrow
    const left = item.x - box.x
    const top = item.y - box.y
    const id = define((id) =>
      `<clipPath id="${id}"><path clip-rule="evenodd" d="M-${BIG} -${BIG}H${BIG}V${BIG}H-${BIG}ZM${n(left)} ${n(top)}h${n(item.width)}v${n(item.height)}h${n(-item.width)}Z"/></clipPath>`
    )
    return `<g clip-path="url(#${id})">${arrow}</g>`
  }

  const parts: Array<string> = []
  const cover = isTransparent(scene.background) || scene.background === "none" ? null : scene.background
  parts.push(`<rect width="${n(box.width)}" height="${n(box.height)}" fill="${xml(cover ?? "none")}"/>`)

  // The mark is cut to the view because blending needs a layer as large as itself.
  const within = (v: number, max: number): number => Math.min(max, Math.max(0, v))
  const blend = mode === "plain" ? "" : ` style="mix-blend-mode:multiply"`
  const marks: Array<string> = []
  for (const node of scene.nodes) {
    const drawn = attempt(() => {
      const main = one(node)
      if (node.label === null) return main
      return (node.item.type === "arrow" && main !== "" ? gap(main, node.label) : main) + text(node.label)
    })
    if (drawn !== null && drawn !== "") {
      parts.push(node.frame === null || mode === "plain" || isInside(node, node.frame) ? drawn : `<g clip-path="url(#${frameClip(node.frame)})">${drawn}</g>`)
    }
    for (const part of [node, node.label]) {
      if (part === null || !scene.highlight.has(part.item.id)) continue
      const x0 = within(part.turned[0] - box.x - 4, box.width)
      const y0 = within(part.turned[1] - box.y - 4, box.height)
      const x1 = within(part.turned[2] - box.x + 4, box.width)
      const y1 = within(part.turned[3] - box.y + 4, box.height)
      if (x1 <= x0 || y1 <= y0) continue
      marks.push(`<rect x="${n(x0)}" y="${n(y0)}" width="${n(x1 - x0)}" height="${n(y1 - y0)}" rx="4" fill="#ffd43b" fill-opacity="0.5"${blend}/>`)
    }
  }
  const content = parts.concat(marks).join("\n")
  return {
    body: scene.dark ? `<g filter="invert(93%) hue-rotate(180deg)">${content}</g>` : content,
    defs: defs.join("\n"),
    used
  }
}

export const document = (box: Box, width: number, height: number, defs: string, body: string, attributes = ""): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" version="1.1"${attributes} viewBox="0 0 ${n(box.width)} ${n(box.height)}" width="${n(width)}" height="${n(height)}">\n<defs>${defs}</defs>\n${body}\n</svg>`
