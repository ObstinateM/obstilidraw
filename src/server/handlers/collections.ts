import { PgClient } from "@effect/sql-pg"
import { Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api, CurrentCaller, Forbidden, Invalid } from "../../shared/Api.ts"
import type { Collection, Person } from "../../shared/Domain.ts"
import { says } from "../../shared/messages.ts"
import { Access, levelOf, type Rights } from "../Access.ts"
import { DbLayer } from "../Db.ts"
import { requireUser } from "../Identity.ts"

export const CollectionsHandlers = HttpApiBuilder.group(Api, "collections", Effect.fn(function*(handlers) {
  const sql = yield* PgClient.PgClient
  const access = yield* Access

  const list = Effect.fnUntraced(function*() {
    const user = yield* requireUser()
    const { key } = yield* CurrentCaller
    const only = key?.collectionId ?? null
    const rows = yield* sql<Rights & Pick<Collection, "id" | "name" | "personal" | "drawings" | "members"> & { owner: Person }>`
      SELECT c.id, c.name, c.owner_id, c.personal_of IS NOT NULL AS personal, w.access AS in_workspace, NULL AS on_drawing,
        json_build_object('id', o.id, 'name', o.name, 'color', o.color) AS owner,
        (SELECT count(*)::int FROM drawings d WHERE d.collection_id = c.id AND d.deleted_at IS NULL) AS drawings,
        (SELECT count(*)::int FROM workspace_members x JOIN users u ON u.id = x.user_id WHERE x.owner_id = c.owner_id AND NOT u.disabled) AS members
      FROM collections c JOIN users o ON o.id = c.owner_id
      LEFT JOIN workspace_members w ON w.owner_id = c.owner_id AND w.user_id = ${user.id}
      WHERE (c.owner_id = ${user.id} OR w.access IS NOT NULL) AND (${only}::uuid IS NULL OR c.id = ${only}::uuid)
      ORDER BY c.owner_id <> ${user.id}, lower(o.name), c.owner_id, c.personal_of IS NULL, lower(c.name)`
    return rows.map((r): Collection => ({
      id: r.id,
      name: r.name,
      owner: r.owner,
      personal: r.personal,
      access: levelOf(r, user.id, key) ?? "read",
      drawings: r.drawings,
      members: r.members
    }))
  })

  /** Whoever draws in a workspace may also tidy it up. Its drafts always stay. */
  const tidy = Effect.fnUntraced(function*(id: string) {
    yield* requireUser("write")
    yield* access.collection(id, "edit")
    const rows = yield* sql`SELECT 1 FROM collections WHERE id = ${id} AND personal_of IS NOT NULL`
    if (rows.length > 0) return yield* new Forbidden({ message: says("The drafts keep their name and their place") })
  })

  return handlers.handleAll({
    list: () => list().pipe(Effect.catchTag("SqlError", Effect.die)),
    create: Effect.fn(function*({ payload }) {
      const user = yield* requireUser("write")
      const { key } = yield* CurrentCaller
      if (key !== null && key.collectionId !== null) return yield* new Forbidden({ message: says("This key is limited to one collection") })
      const owner = payload.workspaceId ?? user.id
      yield* access.workspace(owner, "edit")
      const id = crypto.randomUUID()
      yield* sql`INSERT INTO collections (id, name, owner_id, created_by) VALUES (${id}, ${payload.name}, ${owner}, ${user.id})`
      return (yield* list()).find((c) => c.id === id)!
    }, Effect.catchTag("SqlError", Effect.die)),
    update: Effect.fn(function*({ params, payload }) {
      yield* tidy(params.id)
      yield* sql`UPDATE collections SET name = ${payload.name} WHERE id = ${params.id}`
    }, Effect.catchTag("SqlError", Effect.die)),
    remove: Effect.fn(function*({ params }) {
      yield* tidy(params.id)
      const rows = yield* sql<{ n: number }>`SELECT count(*)::int AS n FROM drawings WHERE collection_id = ${params.id}`
      if ((rows[0]?.n ?? 0) > 0) {
        return yield* new Invalid({ message: says("Move or delete its drawings first, those in the trash included") })
      }
      yield* sql`DELETE FROM collections WHERE id = ${params.id}`
    }, Effect.catchTag("SqlError", Effect.die))
  })
})).pipe(Layer.provide([DbLayer, Access.layer]))
