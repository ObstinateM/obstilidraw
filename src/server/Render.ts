import { NodeServices } from "@effect/platform-node"
import { Context, Effect, Layer } from "effect"
import { makePool, type RenderFailed } from "./render/pool.ts"
import type { Mode, RenderInput } from "./render/scene.ts"

export type { RenderInput } from "./render/scene.ts"

/** Draws elements without a browser, as close as possible to the export of the editor. */
export class Render extends Context.Service<Render, {
  /** A self contained document: fonts and images are inlined. */
  svg(input: RenderInput): Effect.Effect<string>
  /** `width` is the wanted width in pixels; the image is narrower when `maxHeight` or the cap comes first. */
  png(input: RenderInput & { readonly width?: number; readonly maxHeight?: number }): Effect.Effect<Uint8Array>
}>()("obstilidraw/Render") {
  static readonly layer = Layer.effect(
    Render,
    Effect.gen(function*() {
      const run = yield* makePool

      const attempts = Effect.fnUntraced(function*(
        input: RenderInput & { readonly width?: number; readonly maxHeight?: number }, modes: readonly [Mode, Mode]
      ) {
        const { maxHeight, width, ...rest } = input
        const attempt = (mode: Mode, empty: boolean) => run({ input: rest, mode, empty, width, maxHeight })
        const blank = (e: RenderFailed) =>
          Effect.logWarning(`Drawing impossible to render, blank image instead: ${e.reason}`).pipe(Effect.andThen(attempt(modes[1], true)))
        return yield* attempt(modes[0], false).pipe(
          Effect.catch((e) =>
            // What was too slow once would only be slow again.
            modes[0] === modes[1] || e.reason === "timeout" ? blank(e) : Effect.logWarning(`Drawing rendered without clips and blending: ${e.reason}`).pipe(
              Effect.andThen(attempt(modes[1], false)),
              Effect.catch(blank)
            )),
          Effect.orDie
        )
      })

      return Render.of({
        svg: Effect.fn("Render.svg")(function*(input) {
          return new TextDecoder().decode(yield* attempts(input, ["web", "web"]))
        }),
        png: Effect.fn("Render.png")(function*(input) {
          return yield* attempts(input, ["raster", "plain"])
        })
      })
    })
  ).pipe(Layer.provide(NodeServices.layer))
}
