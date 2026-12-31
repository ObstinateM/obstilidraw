import { PgClient } from "@effect/sql-pg"
import { Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api, CurrentCaller, Forbidden, NotFound } from "../../shared/Api.ts"
import type { ApiKey } from "../../shared/Domain.ts"
import { says } from "../../shared/messages.ts"
import { Access } from "../Access.ts"
import { sha256, token } from "../Crypto.ts"
import { DbLayer } from "../Db.ts"
import { requireUser } from "../Identity.ts"

/** Keys are managed by people in person: a leaked key must not be able to make others. */
const inPerson = Effect.gen(function*() {
  const user = yield* requireUser()
  if ((yield* CurrentCaller).key !== null) return yield* new Forbidden({ message: says("A key cannot manage keys") })
  return user
})

export const KeysHandlers = HttpApiBuilder.group(Api, "keys", Effect.fn(function*(handlers) {
  const sql = yield* PgClient.PgClient
  const access = yield* Access
  const select = sql`SELECT k.id, k.name, k.prefix, k.write, k.collection_id, c.name AS collection_name, u.name AS owner, k.last_used_at, k.created_at
    FROM api_keys k JOIN users u ON u.id = k.user_id LEFT JOIN collections c ON c.id = k.collection_id`
  return handlers.handleAll({
    list: Effect.fn(function*() {
      const user = yield* inPerson
      return yield* sql<ApiKey>`${select} WHERE k.user_id = ${user.id} OR ${user.role === "admin"} ORDER BY k.created_at DESC`
    }, Effect.catchTag("SqlError", Effect.die)),
    create: Effect.fn(function*({ payload }) {
      const user = yield* inPerson
      if (payload.collectionId !== null) yield* access.collection(payload.collectionId, "read")
      const id = crypto.randomUUID()
      const secret = `obd_${token(30)}`
      yield* sql`INSERT INTO api_keys (id, user_id, name, prefix, key_hash, write, collection_id)
        VALUES (${id}, ${user.id}, ${payload.name}, ${secret.slice(0, 9)}, ${sha256(secret)}, ${payload.write}, ${payload.collectionId})`
      const rows = yield* sql<ApiKey>`${select} WHERE k.id = ${id}`
      return { key: rows[0]!, secret }
    }, Effect.catchTag("SqlError", Effect.die)),
    revoke: Effect.fn(function*({ params }) {
      const user = yield* inPerson
      const rows = yield* sql`DELETE FROM api_keys WHERE id = ${params.id} AND (user_id = ${user.id} OR ${user.role === "admin"}) RETURNING id`
      if (rows.length === 0) return yield* new NotFound({ message: says("This key no longer exists") })
    }, Effect.catchTag("SqlError", Effect.die))
  })
})).pipe(Layer.provide([DbLayer, Access.layer]))
