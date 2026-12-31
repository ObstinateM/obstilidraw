import { PgClient } from "@effect/sql-pg"
import { Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api, CurrentCaller, Forbidden, NotFound } from "../../shared/Api.ts"
import type { Library } from "../../shared/Domain.ts"
import { says } from "../../shared/messages.ts"
import { DbLayer } from "../Db.ts"
import { requireUser } from "../Identity.ts"

/** Libraries belong to no collection, so a key made for one of them has nothing to do here. */
const drawer = Effect.fnUntraced(function*(need: "read" | "write" = "read") {
  const user = yield* requireUser(need)
  if (((yield* CurrentCaller).key?.collectionId ?? null) !== null) {
    return yield* new Forbidden({ message: says("This key is limited to one collection") })
  }
  return user
})

export const LibrariesHandlers = HttpApiBuilder.group(Api, "libraries", Effect.fn(function*(handlers) {
  const sql = yield* PgClient.PgClient

  const list = (userId: string) =>
    sql<Library>`
      SELECT l.id, l.name, l.shared, l.owner_id = ${userId} AS mine, u.name AS owner,
        (SELECT coalesce(json_agg(json_build_object('id', i.id, 'name', i.name, 'elements', i.elements) ORDER BY i.created_at, i.id), '[]')
          FROM library_items i WHERE i.library_id = l.id) AS items
      FROM libraries l JOIN users u ON u.id = l.owner_id
      WHERE l.owner_id = ${userId} OR l.shared ORDER BY l.owner_id <> ${userId}, lower(l.name)`

  /** Items of a team library may be added by anybody who draws; the library itself stays with its owner. */
  const own = Effect.fnUntraced(function*(id: string, what: "library" | "items") {
    const user = yield* drawer("write")
    const rows = yield* sql<{ ownerId: string; shared: boolean }>`SELECT owner_id, shared FROM libraries WHERE id = ${id}`
    const row = rows[0]
    if (row === undefined || (!row.shared && row.ownerId !== user.id)) return yield* new NotFound({ message: says("This library does not exist") })
    if (row.ownerId === user.id || user.role === "admin" || (what === "items" && user.role === "edit")) return user
    return yield* new Forbidden({ message: says("This library belongs to someone else") })
  })

  const insert = (libraryId: string, item: { readonly name: string; readonly elements: ReadonlyArray<unknown> }) => {
    const id = crypto.randomUUID()
    return sql`INSERT INTO library_items (id, library_id, name, elements, created_at)
      VALUES (${id}, ${libraryId}, ${item.name.slice(0, 200)}, ${sql.json(item.elements)}, clock_timestamp())`.pipe(Effect.as(id))
  }

  return handlers.handleAll({
    list: Effect.fn(function*() {
      return yield* list((yield* drawer()).id)
    }, Effect.catchTag("SqlError", Effect.die)),
    create: Effect.fn(function*({ payload }) {
      const user = yield* drawer("write")
      const id = crypto.randomUUID()
      yield* sql.withTransaction(Effect.gen(function*() {
        yield* sql`INSERT INTO libraries (id, owner_id, name) VALUES (${id}, ${user.id}, ${payload.name})`
        yield* Effect.forEach(payload.items, (item) => insert(id, item), { discard: true })
      }))
      return (yield* list(user.id)).find((l) => l.id === id)!
    }, Effect.catchTag("SqlError", Effect.die)),
    update: Effect.fn(function*({ params, payload }) {
      yield* own(params.id, "library")
      yield* sql`UPDATE libraries SET name = coalesce(${payload.name ?? null}, name), shared = coalesce(${payload.shared ?? null}, shared) WHERE id = ${params.id}`
    }, Effect.catchTag("SqlError", Effect.die)),
    remove: Effect.fn(function*({ params }) {
      yield* own(params.id, "library")
      yield* sql`DELETE FROM libraries WHERE id = ${params.id}`
    }, Effect.catchTag("SqlError", Effect.die)),
    addItem: Effect.fn(function*({ params, payload }) {
      yield* own(params.id, "items")
      return { id: yield* insert(params.id, payload), name: payload.name.slice(0, 200), elements: payload.elements }
    }, Effect.catchTag("SqlError", Effect.die)),
    renameItem: Effect.fn(function*({ params, payload }) {
      yield* own(params.id, "items")
      yield* sql`UPDATE library_items SET name = ${payload.name} WHERE id = ${params.item} AND library_id = ${params.id}`
    }, Effect.catchTag("SqlError", Effect.die)),
    removeItem: Effect.fn(function*({ params }) {
      yield* own(params.id, "items")
      yield* sql`DELETE FROM library_items WHERE id = ${params.item} AND library_id = ${params.id}`
    }, Effect.catchTag("SqlError", Effect.die))
  })
})).pipe(Layer.provide(DbLayer))
