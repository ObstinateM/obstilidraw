import { PgClient } from "@effect/sql-pg"
import { Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api, CurrentCaller, Forbidden, Invalid } from "../../shared/Api.ts"
import { type Access as Level, type Collection, type Member, type Person, strongest } from "../../shared/Domain.ts"
import { says } from "../../shared/messages.ts"
import { Access } from "../Access.ts"
import { DbLayer } from "../Db.ts"
import { requireUser } from "../Identity.ts"
import { Rooms } from "../Rooms.ts"

export const CollectionsHandlers = HttpApiBuilder.group(Api, "collections", Effect.fn(function*(handlers) {
  const sql = yield* PgClient.PgClient
  const access = yield* Access
  const rooms = yield* Rooms

  interface Row {
    readonly id: string
    readonly name: string
    readonly personalOf: string | null
    readonly teamAccess: "read" | "edit" | null
    readonly mine: Level | null
    readonly drawings: number
    readonly members: number
  }

  const list = Effect.fnUntraced(function*() {
    const user = yield* requireUser()
    const { key } = yield* CurrentCaller
    const rows = yield* sql<Row>`
      SELECT c.id, c.name, c.personal_of, c.team_access, m.access AS mine,
        (SELECT count(*)::int FROM drawings d WHERE d.collection_id = c.id AND d.deleted_at IS NULL) AS drawings,
        CASE WHEN c.personal_of IS NOT NULL THEN 1
          WHEN c.team_access IS NOT NULL THEN (SELECT count(*)::int FROM users u WHERE NOT u.disabled)
          ELSE (SELECT count(*)::int FROM users u WHERE NOT u.disabled AND (u.role = 'admin' OR EXISTS (
            SELECT 1 FROM collection_members x WHERE x.collection_id = c.id AND x.user_id = u.id))) END AS members
      FROM collections c LEFT JOIN collection_members m ON m.collection_id = c.id AND m.user_id = ${user.id}
      WHERE (c.personal_of = ${user.id} OR (c.personal_of IS NULL AND
          (${user.role === "admin"} OR c.team_access IS NOT NULL OR m.access IS NOT NULL)))
        AND (${key?.collectionId ?? null}::uuid IS NULL OR c.id = ${key?.collectionId ?? null}::uuid)
      ORDER BY c.personal_of IS NOT NULL, lower(c.name)`
    return rows.map((r): Collection => {
      const level = r.personalOf !== null || user.role === "admin" ? "manage" as const : strongest(r.teamAccess, r.mine) ?? "read"
      const spoken = level === "read" ? "comment" as const : level
      return {
        id: r.id,
        name: r.name,
        teamAccess: r.teamAccess,
        personal: r.personalOf !== null,
        access: key !== null && !key.write ? "read" : user.role === "read" ? "comment" : spoken,
        drawings: r.drawings,
        members: r.members
      }
    })
  })

  /** Everybody connected to a drawing of the collection goes through the access check again. */
  const recheckAll = Effect.fnUntraced(function*(id: string) {
    const rows = yield* sql<{ id: string }>`SELECT id FROM drawings WHERE collection_id = ${id}`
    yield* Effect.forEach(rows, (r) => rooms.recheck(r.id), { discard: true })
  })

  const team = Effect.fnUntraced(function*(id: string) {
    yield* requireUser("write")
    yield* access.collection(id, "manage")
    const rows = yield* sql`SELECT 1 FROM collections WHERE id = ${id} AND personal_of IS NOT NULL`
    if (rows.length > 0) return yield* new Forbidden({ message: says("Your drafts stay private") })
  })

  return handlers.handleAll({
    list: () => list().pipe(Effect.catchTag("SqlError", Effect.die)),
    create: Effect.fn(function*({ payload }) {
      const user = yield* requireUser("write")
      const { key } = yield* CurrentCaller
      if (user.role === "read") return yield* new Forbidden({ message: says("Your role does not allow creating a collection") })
      if (key !== null && key.collectionId !== null) return yield* new Forbidden({ message: says("This key is limited to one collection") })
      const id = crypto.randomUUID()
      yield* sql.withTransaction(Effect.gen(function*() {
        yield* sql`INSERT INTO collections (id, name, team_access, created_by) VALUES (${id}, ${payload.name}, ${payload.teamAccess}, ${user.id})`
        yield* sql`INSERT INTO collection_members (collection_id, user_id, access) VALUES (${id}, ${user.id}, 'manage')`
      }))
      return (yield* list()).find((c) => c.id === id)!
    }, Effect.catchTag("SqlError", Effect.die)),
    update: Effect.fn(function*({ params, payload }) {
      yield* team(params.id)
      if (payload.name !== undefined) yield* sql`UPDATE collections SET name = ${payload.name} WHERE id = ${params.id}`
      if (payload.teamAccess !== undefined) {
        yield* sql`UPDATE collections SET team_access = ${payload.teamAccess} WHERE id = ${params.id}`
        yield* recheckAll(params.id)
      }
    }, Effect.catchTag("SqlError", Effect.die)),
    remove: Effect.fn(function*({ params }) {
      yield* team(params.id)
      const rows = yield* sql<{ n: number }>`SELECT count(*)::int AS n FROM drawings WHERE collection_id = ${params.id}`
      if ((rows[0]?.n ?? 0) > 0) {
        return yield* new Invalid({ message: says("Move or delete its drawings first, those in the trash included") })
      }
      yield* sql`DELETE FROM collections WHERE id = ${params.id}`
    }, Effect.catchTag("SqlError", Effect.die)),
    members: Effect.fn(function*({ params }) {
      yield* requireUser()
      yield* access.collection(params.id, "read")
      const rows = yield* sql<Person & { email: string; access: Level | null; role: string; teamAccess: Level | null; personalOf: string | null }>`
        SELECT u.id, u.name, u.color, u.email, u.role, m.access, c.team_access, c.personal_of FROM collections c CROSS JOIN users u
        LEFT JOIN collection_members m ON m.collection_id = c.id AND m.user_id = u.id
        WHERE c.id = ${params.id} AND NOT u.disabled ORDER BY lower(u.name)`
      return rows.flatMap((r): Array<Member> => {
        const admin = r.personalOf === null ? r.role === "admin" : r.personalOf === r.id
        const level = admin ? "manage" as const : strongest(r.access, r.teamAccess)
        if (level === null) return []
        return [{
          user: { id: r.id, name: r.name, color: r.color },
          email: r.email,
          access: level,
          inherited: admin || r.access === null
        }]
      })
    }, Effect.catchTag("SqlError", Effect.die)),
    setMember: Effect.fn(function*({ params, payload }) {
      yield* team(params.id)
      yield* sql`INSERT INTO collection_members (collection_id, user_id, access) VALUES (${params.id}, ${params.user}, ${payload.access})
        ON CONFLICT (collection_id, user_id) DO UPDATE SET access = excluded.access`
      yield* recheckAll(params.id)
    }, Effect.catchTag("SqlError", Effect.die)),
    removeMember: Effect.fn(function*({ params }) {
      yield* team(params.id)
      yield* sql`DELETE FROM collection_members WHERE collection_id = ${params.id} AND user_id = ${params.user}`
      yield* recheckAll(params.id)
    }, Effect.catchTag("SqlError", Effect.die))
  })
})).pipe(Layer.provide([DbLayer, Access.layer, Rooms.layer]))
