import { Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../../shared/Api.ts"
import { Drawings } from "../Drawings.ts"

export const DrawingsHandlers = HttpApiBuilder.group(Api, "drawings", Effect.fn(function*(handlers) {
  const drawings = yield* Drawings
  return handlers.handleAll({
    list: ({ query }) =>
      drawings.list({ collectionId: query.collectionId, trash: query.trash === "1", recent: query.recent === "1" }),
    create: ({ payload }) => drawings.create(payload),
    get: ({ params }) => drawings.get(params.id),
    update: ({ params, payload }) => drawings.update(params.id, payload),
    elements: ({ params, payload }) => drawings.putElements(params.id, payload.elements),
    deck: ({ params, payload }) => drawings.setDeck(params.id, payload),
    copy: ({ params }) => drawings.copy(params.id),
    trash: ({ params }) => drawings.trash(params.id),
    untrash: ({ params }) => drawings.untrash(params.id),
    destroy: ({ params }) => drawings.destroy(params.id),
    emptyTrash: () => drawings.emptyTrash,
    versions: ({ params }) => drawings.versions(params.id),
    nameVersion: ({ params, payload }) => drawings.nameVersion(params.id, payload.name),
    version: ({ params }) => drawings.version(params.id, params.version),
    renameVersion: ({ params, payload }) => drawings.renameVersion(params.id, params.version, payload.name),
    restoreVersion: ({ params }) => drawings.restoreVersion(params.id, params.version),
    copyVersion: ({ params }) => drawings.copyVersion(params.id, params.version),
    search: ({ query }) => drawings.search(query)
  })
})).pipe(Layer.provide(Drawings.layer))
