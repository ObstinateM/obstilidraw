import { Resvg } from "@resvg/resvg-js"
import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Render } from "../src/server/Render.ts"
import type { Element } from "../src/shared/Domain.ts"

let count = 0
const el = (type: string, x: number, y: number, width: number, height: number, more: Record<string, unknown> = {}): Element => ({
  id: `e${++count}`, type, x, y, width, height, version: 1, versionNonce: 1, isDeleted: false, index: `a${String(count).padStart(4, "0")}`,
  angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid",
  roughness: 0, opacity: 100, seed: 7, roundness: null, frameId: null, ...more
})
const text = (value: string, x: number, y: number, more: Record<string, unknown> = {}): Element =>
  el("text", x, y, 200, 25, { text: value, fontSize: 20, fontFamily: 5, lineHeight: 1.25, textAlign: "left", containerId: null, ...more })

interface Pixels {
  readonly width: number
  readonly height: number
  at(x: number, y: number): string
  /** Number of pixels that are not white. */
  readonly ink: number
}
const read = (png: Uint8Array): Pixels => {
  const view = new DataView(png.buffer, png.byteOffset)
  const width = view.getUint32(16)
  const height = view.getUint32(20)
  const { pixels } = new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><image width="${width}" height="${height}" href="data:image/png;base64,${Buffer.from(png).toString("base64")}"/></svg>`,
    { font: { loadSystemFonts: false } }
  ).render()
  let ink = 0
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i]! + pixels[i + 1]! + pixels[i + 2]! < 600) ink++
  return { width, height, ink, at: (x, y) => pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 4).toString("hex") }
}
/** A plain red PNG. */
const square = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="red"/></svg>`).render().asPng()
const wellFormed = (svg: string) => new Resvg(svg, { font: { loadSystemFonts: false } })

layer(Render.layer, { timeout: 20_000 })("Render", (it) => {
  const png = Effect.fnUntraced(function*(input: Parameters<Render["Service"]["png"]>[0]) {
    return read(yield* (yield* Render).png(input))
  })
  const svg = Effect.fnUntraced(function*(input: Parameters<Render["Service"]["svg"]>[0]) {
    return yield* (yield* Render).svg(input)
  })

  it.effect("sizes the image", () =>
    Effect.gen(function*() {
      const elements = [el("rectangle", 100, 100, 200, 100)]
      const size = (p: Pixels) => [p.width, p.height]
      assert.deepStrictEqual(size(yield* png({ elements })), [248, 148])
      assert.deepStrictEqual(size(yield* png({ elements, padding: 0 })), [200, 100])
      assert.deepStrictEqual(size(yield* png({ elements, padding: 0, width: 400 })), [400, 200])
      assert.deepStrictEqual(size(yield* png({ elements, padding: 0, width: 400, maxHeight: 50 })), [100, 50])
      assert.deepStrictEqual(size(yield* png({ elements, box: { x: 0, y: 0, width: 50, height: 80 } })), [50, 80])
      assert.deepStrictEqual(size(yield* png({ elements, padding: 0, width: 90_000 })), [4096, 2048])
      const wide = yield* svg({ elements: [el("rectangle", 0, 0, 100_000, 50_000)], padding: 0 })
      assert.include(wide, `width="4096" height="2048"`)
    }))

  it.effect("gives a blank image for an empty drawing", () =>
    Effect.gen(function*() {
      const image = yield* png({ elements: [] })
      assert.deepStrictEqual([image.width, image.height, image.ink], [640, 480, 0])
      assert.strictEqual((yield* png({ elements: [], background: "transparent" })).at(5, 5), "00000000")
      assert.strictEqual((yield* png({ elements: [el("rectangle", 0, 0, 50, 50, { isDeleted: true })] })).ink, 0)
    }))

  it.effect("draws the sticky notes, pie slices and arrow heads of the current editor", () =>
    Effect.gen(function*() {
      const note = yield* png({ padding: 0, elements: [el("stickynote", 0, 0, 100, 100, { backgroundColor: "#ffdf6b", created: 1.6e12 })] })
      assert.strictEqual(note.at(50, 40), "ffdf6bff")
      // A quarter of a disc: filled below on the right, where the angles start, and empty across.
      const slice = yield* png({
        padding: 0,
        elements: [el("ellipse", 0, 0, 100, 100, { backgroundColor: "#ff0000", arc: { start: 0, sweep: Math.PI / 2 } })]
      })
      assert.strictEqual(slice.at(70, 70), "ff0000ff")
      assert.strictEqual(slice.at(25, 25), "ffffffff")
      const arrow = (endArrowhead: string | null) =>
        png({ padding: 20, elements: [el("arrow", 0, 0, 100, 0, { points: [[0, 0], [100, 0]], startArrowhead: null, endArrowhead })] })
      const bare = yield* arrow(null)
      for (const head of ["cardinality_one", "cardinality_many", "cardinality_zero_or_many", "crowfoot_many", "circle_outline"]) {
        assert.isAbove((yield* arrow(head)).ink, bare.ink, head)
      }
    }))

  it.effect("escapes what users write and never points to another host", () =>
    Effect.gen(function*() {
      const attack = `"><script>alert(1)</script><image href="https://evil.test/a.png"/>&`
      const out = yield* svg({
        background: `url(https://evil.test/a)`,
        elements: [
          text(`${attack}\u0000\u000b\ud800`, 0, 0),
          el("rectangle", 0, 50, 100, 50, { id: attack, strokeColor: attack, backgroundColor: "url(https://evil.test/b)", link: attack }),
          el("frame", 0, 200, 900, 50, { name: attack }),
          el("embeddable", 0, 300, 300, 200, { link: attack }),
          el("image", 0, 600, 50, 50, { fileId: "f" })
        ],
        files: new Map([["f", { mime: `image/png"><script>`, data: new Uint8Array([1, 2]) }]])
      })
      wellFormed(out)
      assert.notInclude(out, "<script")
      assert.notMatch(out, /href="(?!#|data:)/)
      assert.notInclude(out, "url(https")
    }))

  it.effect("skips malformed elements and draws the others", () =>
    Effect.gen(function*() {
      const good = el("rectangle", 0, 0, 100, 100, { backgroundColor: "#ff0000" })
      const bad = [
        el("line", 0, 0, 10, 10), el("arrow", 0, 0, 10, 10, { points: [] }), el("arrow", 0, 0, 10, 10, { points: [[0, NaN], [1]] }),
        el("freedraw", 0, 0, 10, 10, { points: "no" }), el("rectangle", NaN, 0, 10, 10), el("rectangle", 0, 0, Infinity, 10),
        el("hologram", 0, 0, 10, 10), el("text", 0, 0, 10, 10), el("text", 0, 0, 10, 10, { text: 12 }), null as unknown as Element
      ]
      const image = yield* png({ elements: [...bad, good], padding: 0 })
      assert.deepStrictEqual([image.width, image.height, image.at(50, 50)], [100, 100, "ff0000ff"])

      const odd = [
        el("rectangle", 0, 0, 50, 50, { roughness: NaN, strokeWidth: -4, seed: "x", opacity: null, angle: "north", roundness: 3, fillStyle: 1 }),
        el("arrow", 0, 0, 0, 0, { points: [[0, 0]], endArrowhead: "arrow" }), el("arrow", 0, 0, 0, 0, { points: [[0, 0], [0, 0]], endArrowhead: "triangle" }),
        el("text", 0, 0, 0, 0, { text: "", fontSize: 0, fontFamily: 77, lineHeight: 0 }),
        el("image", 0, 0, 10, 10, { crop: { x: 0, y: 0, width: 0, height: 0 }, scale: "no" })
      ]
      wellFormed(yield* svg({ elements: odd }))
      assert.isAbove((yield* png({ elements: odd })).width, 0)
    }))

  it.effect("marks the highlighted elements only", () =>
    Effect.gen(function*() {
      const a = el("rectangle", 0, 0, 100, 100)
      const b = el("rectangle", 200, 0, 100, 100)
      const image = yield* png({ elements: [a, b], padding: 0, highlight: [a.id, "unknown"] })
      assert.strictEqual(image.at(250, 50), "ffffffff")
      const [red, , blue] = Buffer.from(image.at(50, 50), "hex")
      assert.isAbove(red!, 240)
      assert.isBelow(blue!, 180)
    }))

  it.effect("crops to a frame, without its outline or what belongs to others", () =>
    Effect.gen(function*() {
      const frame = el("frame", 100, 100, 200, 100, { name: "Une étape" })
      const other = el("frame", 100, 100, 50, 50)
      const elements = [
        frame,
        other,
        el("rectangle", 250, 150, 200, 200, { frameId: frame.id, backgroundColor: "#00ff00", strokeColor: "transparent" }),
        el("rectangle", 100, 100, 40, 40, { frameId: other.id, backgroundColor: "#ff0000" })
      ]
      const image = yield* png({ elements, frame: frame.id })
      assert.deepStrictEqual([image.width, image.height], [200, 100])
      assert.strictEqual(image.at(180, 80), "00ff00ff")
      for (const x of [0, 20, 100]) assert.strictEqual(image.at(x, 0), "ffffffff")
      assert.strictEqual(image.at(20, 20), "ffffffff")
      const whole = yield* png({ elements, frame: "unknown", padding: 0 })
      assert.isAbove(whole.height, 110)
      assert.isAbove(whole.ink, 0)
    }))

  it.effect("clips the children of a frame", () =>
    Effect.gen(function*() {
      const frame = el("frame", 0, 0, 100, 100)
      const child = el("rectangle", 50, 20, 200, 50, { frameId: frame.id, backgroundColor: "#00ff00", strokeColor: "transparent" })
      const image = yield* png({ elements: [child, frame], box: { x: 0, y: 0, width: 300, height: 100 } })
      assert.strictEqual(image.at(75, 40), "00ff00ff")
      assert.strictEqual(image.at(150, 40), "ffffffff")
    }))

  it.effect("draws accented letters and punctuation in every font", () =>
    Effect.gen(function*() {
      for (const fontFamily of [1, 2, 3, 5, 6, 7, 8, 9]) {
        for (const letter of "éàçœÀ€«…\u2019") {
          const image = yield* png({ elements: [text(letter, 0, 0, { fontFamily, fontSize: 60, width: 60, height: 75 })], padding: 0 })
          assert.isAbove(image.ink, 15, `${letter} in font ${fontFamily}`)
        }
        const plain = yield* png({ elements: [text("e", 0, 0, { fontFamily, fontSize: 60 })], padding: 0 })
        const accented = yield* png({ elements: [text("e\u0301", 0, 0, { fontFamily, fontSize: 60 })], padding: 0 })
        assert.isAbove(accented.ink, plain.ink)
      }
    }), 30_000)

  it.effect("keeps the lines of a text that mixes fonts", () =>
    Effect.gen(function*() {
      const image = yield* png({ elements: [text("fi AV € \u2192 \u65e5\u672c \u{1F600} fin", 0, 0, { fontFamily: 6 })], padding: 0 })
      assert.isAbove(image.ink, 200)
    }))

  it.effect("embeds only the fonts in use", () =>
    Effect.gen(function*() {
      const faces = (out: string) => [...out.matchAll(/@font-face\{font-family:"([^"]+)"/g)].map((m) => m[1])
      assert.deepStrictEqual(faces(yield* svg({ elements: [el("rectangle", 0, 0, 10, 10)] })), [])
      assert.deepStrictEqual(faces(yield* svg({ elements: [text("été", 0, 0)] })), ["Excalifont"])
      assert.deepStrictEqual(faces(yield* svg({ elements: [text("été", 0, 0, { fontFamily: 2 })] })), ["Liberation Sans"])
    }))

  it.effect("leaves a gap in an arrow behind its label", () =>
    Effect.gen(function*() {
      const arrow = el("arrow", 0, 50, 300, 0, { points: [[0, 0], [300, 0]], endArrowhead: null })
      const label = text(" ", 0, 0, { containerId: arrow.id, width: 100 })
      const image = yield* png({ elements: [arrow, label], box: { x: 0, y: 0, width: 300, height: 100 } })
      const column = (x: number) => Array.from({ length: 20 }, (_, i) => image.at(x, 40 + i)).some((p) => p !== "ffffffff")
      assert.deepStrictEqual([column(50), column(150), column(250)], [true, false, true])
    }))

  it.effect("survives what makes resvg abort", () =>
    Effect.gen(function*() {
      const trap = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><g opacity=".5"><rect x="9000" width="5" height="5"/><rect x="9000" width="9" height="5"/></g></svg>`
      const elements = [el("rectangle", 0, 0, 100, 100, { backgroundColor: "#ff0000" }), el("image", 200, 0, 100, 100, { fileId: "trap" })]
      const image = yield* png({
        elements,
        padding: 0,
        files: new Map([["trap", { mime: "image/svg+xml", data: new TextEncoder().encode(trap) }]])
      })
      assert.strictEqual(image.at(50, 50), "ff0000ff")
      assert.strictEqual((yield* png({ elements, padding: 0 })).width, 300)
    }))

  it.effect("never lets an image reach the files of the server or ask for gigabytes", () =>
    Effect.gen(function*() {
      const folder = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "obstilidraw-secret-")))
      const secret = join(folder, "secret.png")
      yield* Effect.promise(() => writeFile(secret, square))
      const show = (mime: string, data: Uint8Array | string) =>
        png({
          elements: [el("image", 0, 0, 100, 100, { fileId: "f" })], width: 100, padding: 0,
          files: new Map([["f", { mime, data: typeof data === "string" ? new TextEncoder().encode(data) : data }]])
        })
      const svgOf = (inside: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">${inside}</svg>`
      const red = (p: Pixels) => p.at(50, 50) === "ff0000ff"
      assert.isTrue(red(yield* show("image/png", square)), "a plain image is drawn")
      assert.isTrue(red(yield* show("image/svg+xml", svgOf(`<rect width="100" height="100" fill="red"/>`))), "a plain SVG is drawn")
      assert.isFalse(red(yield* show("image/svg+xml", svgOf(
        `<filter id="f" x="0" y="0" width="1" height="1"><feImage href="${secret}"/></filter><rect width="100" height="100" filter="url(#f)"/>`
      ))))
      assert.isFalse(red(yield* show("image/svg+xml", svgOf(`<image width="100" height="100" href="${secret}"/>`))))
      const huge = Buffer.from(square)
      huge.writeUInt32BE(60_000, 16)
      huge.writeUInt32BE(60_000, 20)
      yield* show("image/png", huge)
    }))

  it.effect("leaves the server free while it draws, even something made to be slow", () =>
    Effect.gen(function*() {
      const elements = Array.from({ length: 300 }, (_, i) => el("frame", i * 10, 0, 1, 1, { name: "W".repeat(2000) })).concat(
        Array.from({ length: 200 }, () => el("ellipse", 0, 0, 60_000, 60_000, { fillStyle: "zigzag", backgroundColor: "#ff0000", strokeWidth: 1 }))
      )
      let last = performance.now()
      let longest = 0
      const beat = setInterval(() => {
        const now = performance.now()
        longest = Math.max(longest, now - last)
        last = now
      }, 10)
      yield* png({ elements, width: 640 }).pipe(Effect.ensuring(Effect.sync(() => clearInterval(beat))))
      assert.isBelow(longest, 500)
    }), 60_000)

  it.effect("draws 300 elements in less than a second", () =>
    Effect.gen(function*() {
      const elements = Array.from({ length: 300 }, (_, i) =>
        i % 3 === 0
          ? text(`Étape ${i}`, (i % 20) * 150, Math.floor(i / 20) * 120)
          : el(i % 3 === 1 ? "rectangle" : "ellipse", (i % 20) * 150, Math.floor(i / 20) * 120, 120, 80, {
            backgroundColor: "#a5d8ff", fillStyle: "hachure", roughness: 1, roundness: { type: 3 }, seed: i
          }))
      yield* png({ elements, width: 640 })
      const start = performance.now()
      yield* (yield* Render).png({ elements, width: 640 })
      assert.isBelow(performance.now() - start, 1000)
    }))
})
