import { PgClient } from "@effect/sql-pg"
import { Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api, Forbidden, Invalid, NotFound } from "../../shared/Api.ts"
import type { LinkAccess, Member, Person } from "../../shared/Domain.ts"
import { says } from "../../shared/messages.ts"
import { Access } from "../Access.ts"
import { DbLayer } from "../Db.ts"
import { requireInPerson, requireUser } from "../Identity.ts"
import { Invites } from "../Invites.ts"
import { Rooms } from "../Rooms.ts"

/** The people of a workspace. Only its owner decides who they are. */
export const WorkspacesHandlers = HttpApiBuilder.group(Api, "workspaces", Effect.fn(function*(handlers) {
  const sql = yield* PgClient.PgClient
  const access = yield* Access
  const invites = yield* Invites
  const rooms = yield* Rooms

  const mine = Effect.fnUntraced(function*(id: string) {
    const user = yield* requireInPerson
    yield* access.workspace(id, "read")
    if (user.id !== id) return yield* new Forbidden({ message: says("Only the owner of the workspace can do this") })
    return user
  })

  /** Everybody connected to a drawing of the workspace goes through the access check again. */
  const recheckAll = Effect.fnUntraced(function*(id: string) {
    const open = Array.from((yield* rooms.online).keys())
    if (open.length === 0) return
    const rows = yield* sql<{ id: string }>`SELECT d.id FROM drawings d JOIN collections c ON c.id = d.collection_id
      WHERE c.owner_id = ${id} AND ${sql.in("d.id", open)}`
    yield* Effect.forEach(rows, (r) => rooms.recheck(r.id), { discard: true })
  })

  const put = Effect.fnUntraced(function*(id: string, person: string, level: LinkAccess) {
    yield* sql`INSERT INTO workspace_members (owner_id, user_id, access) VALUES (${id}, ${person}, ${level})
      ON CONFLICT (owner_id, user_id) DO UPDATE SET access = excluded.access`
    yield* recheckAll(id)
  })

  return handlers.handleAll({
    members: Effect.fn(function*({ params }) {
      yield* requireUser()
      yield* access.workspace(params.id, "read")
      const rows = yield* sql<Person & { email: string; access: LinkAccess | null }>`
        SELECT u.id, u.name, u.color, u.email, w.access FROM users u
        LEFT JOIN workspace_members w ON w.user_id = u.id AND w.owner_id = ${params.id}
        WHERE u.id = ${params.id} OR (w.access IS NOT NULL AND NOT u.disabled)
        ORDER BY w.access IS NOT NULL, lower(u.name)`
      return rows.map((r): Member => ({
        user: { id: r.id, name: r.name, color: r.color },
        email: r.email,
        access: r.access ?? "manage",
        inherited: r.access === null
      }))
    }, Effect.catchTag("SqlError", Effect.die)),
    invite: Effect.fn(function*({ params, payload }) {
      const user = yield* mine(params.id)
      const known = yield* invites.known(payload.email)
      if (known === user.id) return yield* new Invalid({ message: says("This workspace is already yours") })
      if (known !== null) {
        yield* put(params.id, known, payload.access)
        return { invite: null }
      }
      return { invite: yield* invites.create({ email: payload.email, by: user.id, workspaceId: params.id, access: payload.access }) }
    }, Effect.catchTag("SqlError", Effect.die)),
    setMember: Effect.fn(function*({ params, payload }) {
      yield* mine(params.id)
      const rows = yield* sql`SELECT 1 FROM workspace_members WHERE owner_id = ${params.id} AND user_id = ${params.user}`
      if (rows.length === 0) return yield* new NotFound({ message: says("This account does not exist") })
      yield* put(params.id, params.user, payload.access)
    }, Effect.catchTag("SqlError", Effect.die)),
    removeMember: Effect.fn(function*({ params }) {
      // Anybody may leave a workspace they were invited to.
      if ((yield* requireInPerson).id !== params.user) yield* mine(params.id)
      const gone = yield* sql`DELETE FROM workspace_members WHERE owner_id = ${params.id} AND user_id = ${params.user} RETURNING user_id`
      if (gone.length > 0) yield* recheckAll(params.id)
    }, Effect.catchTag("SqlError", Effect.die))
  })
})).pipe(Layer.provide([DbLayer, Access.layer, Invites.layer, Rooms.layer]))
