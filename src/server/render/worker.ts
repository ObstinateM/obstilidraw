import { NodeServices } from "@effect/platform-node"
import { Resvg } from "@resvg/resvg-js"
import { Effect, Scope } from "effect"
import type { Box } from "../../shared/elements.ts"
import { type Fonts, makeFonts } from "./fonts.ts"
import { document, draw, layout, type Mode, type RenderInput, textsOf } from "./scene.ts"

export interface Job {
  readonly id: number
  readonly input: RenderInput
  readonly mode: Mode
  /** Only the background, when the drawing itself cannot be survived. */
  readonly empty: boolean
  readonly width: number | undefined
  readonly maxHeight: number | undefined
}
export interface Done {
  readonly id: number
  readonly data: Uint8Array | null
}

/** Largest side of an image, in pixels. */
const MAX_SIDE = 4096
const positive = (v: number | undefined): number => (v !== undefined && v > 0 ? v : Infinity)

/** Scale that fits in both limits; without limits the drawing keeps its own size. */
const scaleOf = (box: Box, width?: number, maxHeight?: number): number => {
  const wanted = positive(width) === Infinity ? 1 : width! / box.width
  return Math.min(wanted, positive(maxHeight) / box.height, MAX_SIDE / box.width, MAX_SIDE / box.height)
}

const paint = Effect.fnUntraced(function*(fonts: Fonts, { empty, input, maxHeight, mode, width }: Job) {
  const all = layout(input)
  yield* fonts.prepare(textsOf(all))
  const scene = empty ? { ...all, nodes: [] } : all
  const { body, defs, used } = draw(scene, fonts, mode)
  const { box } = scene
  if (mode === "web") {
    const css = yield* fonts.css(used)
    const scale = scaleOf(box)
    const style = css === "" ? "" : `<style>${css}</style>`
    return new TextEncoder().encode(document(box, box.width * scale, box.height * scale, style + defs, body))
  }
  const scale = scaleOf(box, width, maxHeight)
  const side = (n: number) => Math.min(MAX_SIDE, Math.max(1, Math.round(n * scale)))
  // Whole pixels: the box is stretched by less than one of them rather than leaving an empty edge.
  const source = document(box, side(box.width), side(box.height), defs, body, ` preserveAspectRatio="none"`)
  const fontFiles = [...used.keys()].map((f) => f.file)
  return new Uint8Array(new Resvg(source, { font: { loadSystemFonts: false, fontFiles }, logLevel: "off" }).render().asPng())
})

// The parent owns the temporary folder and erases it: this process may die at any moment.
const fonts = Effect.runPromise(makeFonts.pipe(Effect.provideService(Scope.Scope, Scope.makeUnsafe()), Effect.provide(NodeServices.layer)))

process.on("message", (job: Job) => {
  fonts.then((f) => Effect.runPromise(paint(f, job))).then(
    (data) => process.send!({ id: job.id, data } satisfies Done),
    // The parent tries again with a simpler drawing.
    () => process.send!({ id: job.id, data: null } satisfies Done)
  )
})
// The parent is gone: nothing is left to do.
process.on("disconnect", () => process.exit(0))
