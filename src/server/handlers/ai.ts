import { Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api, CurrentCaller, Forbidden } from "../../shared/Api.ts"
import { says } from "../../shared/messages.ts"
import { Ai } from "../Ai.ts"
import { requireAdmin, requireUser } from "../Identity.ts"

const drawer = Effect.gen(function*() {
  const user = yield* requireUser("write")
  if (user.role === "read") return yield* new Forbidden({ message: says("Your role does not allow using the AI") })
  return user
})

const ownerOf = (scope: "instance" | "mine", need: "read" | "write") =>
  scope === "instance"
    ? Effect.as(requireAdmin, { scope })
    : Effect.map(requireUser(need), (user) => ({ scope, userId: user.id }))

export const AiHandlers = HttpApiBuilder.group(Api, "ai", Effect.fn(function*(handlers) {
  const ai = yield* Ai
  return handlers.handleAll({
    diagram: Effect.fn(function*({ payload }) {
      const user = yield* drawer
      return { mermaid: yield* ai.diagram(user.id, payload.prompt, payload.kind) }
    }),
    code: Effect.fn(function*({ payload }) {
      const user = yield* drawer
      return { html: yield* ai.code(user.id, payload.image, payload.texts) }
    }),
    settings: Effect.fn(function*({ params }) {
      return yield* ai.settings(yield* ownerOf(params.scope, "read"))
    }),
    setSettings: Effect.fn(function*({ params, payload }) {
      // A leaked key could otherwise point the assistant, and the secret it sends, at another server.
      if ((yield* CurrentCaller).key !== null) return yield* new Forbidden({ message: says("A key cannot change these settings") })
      yield* ai.setSettings(yield* ownerOf(params.scope, "write"), payload)
    })
  })
})).pipe(Layer.provide(Ai.layer))
