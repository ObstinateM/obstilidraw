import { PgClient } from "@effect/sql-pg"
import { Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api, Invalid, NotFound } from "../../shared/Api.ts"
import type { Person, User } from "../../shared/Domain.ts"
import { says } from "../../shared/messages.ts"
import { Access } from "../Access.ts"
import { DbLayer } from "../Db.ts"
import { requireAdmin, requireUser } from "../Identity.ts"
import { Invites } from "../Invites.ts"
import { Passwords } from "../Passwords.ts"
import { Rooms } from "../Rooms.ts"

export const PeopleHandlers = HttpApiBuilder.group(Api, "people", Effect.fn(function*(handlers) {
  const sql = yield* PgClient.PgClient
  const invites = yield* Invites
  const rooms = yield* Rooms
  const access = yield* Access
  const passwords = yield* Passwords
  return handlers.handleAll({
    list: Effect.fn(function*() {
      yield* requireUser()
      return yield* sql<Person>`SELECT id, name, color FROM users WHERE NOT disabled ORDER BY lower(name)`
    }, Effect.catchTag("SqlError", Effect.die)),
    presence: Effect.fn(function*() {
      yield* requireUser()
      const online = yield* rooms.online
      const readable = yield* Effect.filter(
        Array.from(online.keys()),
        (id) => access.drawing(id, "read").pipe(Effect.isSuccess),
        { concurrency: 4 }
      )
      const open = readable.length === 0
        ? []
        : yield* sql<{ id: string; title: string }>`SELECT id, title FROM drawings WHERE id IN ${sql.in(readable)} ORDER BY lower(title)`
      const inside = Array.from(online.values()).flat().flatMap((p) => p.userId === null ? [] : [p.userId])
      // The pages ask for news every few seconds, and an open drawing keeps its connection.
      const people = yield* sql<Person>`SELECT id, name, color FROM users WHERE NOT disabled
        AND (last_seen_at > now() - interval '2 minutes' ${inside.length === 0 ? sql`` : sql`OR id IN ${sql.in(inside)}`})
        ORDER BY lower(name)`
      return people.map((person) => ({
        ...person,
        drawings: open.filter((d) => online.get(d.id)?.some((p) => p.userId === person.id) === true)
      }))
    }, Effect.catchTag("SqlError", Effect.die)),
    users: Effect.fn(function*() {
      yield* requireAdmin
      return yield* sql<User & { collections: Array<string> }>`
        SELECT u.id, u.name, u.email, u.role, u.color, u.disabled, u.last_seen_at,
          (SELECT coalesce(json_agg(c.name ORDER BY lower(c.name)), '[]') FROM collections c
            WHERE c.personal_of IS NULL AND (u.role = 'admin' OR c.team_access IS NOT NULL
              OR EXISTS (SELECT 1 FROM collection_members m WHERE m.collection_id = c.id AND m.user_id = u.id))) AS collections
        FROM users u ORDER BY u.disabled, lower(u.name)`
    }, Effect.catchTag("SqlError", Effect.die)),
    updateUser: Effect.fn(function*({ params, payload }) {
      const me = yield* requireAdmin
      if (me.id === params.id) return yield* new Invalid({ message: says("Ask another admin to change your own account") })
      const rows = yield* sql`UPDATE users SET role = coalesce(${payload.role ?? null}, role), role_from_group = role_from_group AND ${payload.role === undefined}, disabled = coalesce(${payload.disabled ?? null}, disabled)
        WHERE id = ${params.id} RETURNING id`
      if (rows.length === 0) return yield* new NotFound({ message: says("This account does not exist") })
      if (payload.disabled === true) yield* sql`DELETE FROM sessions WHERE user_id = ${params.id}`
      const online = yield* rooms.online
      yield* Effect.forEach(online, ([id, peers]) => peers.some((p) => p.userId === params.id) ? rooms.recheck(id) : Effect.void, { discard: true })
    }, Effect.catchTag("SqlError", Effect.die)),
    resetPassword: ({ params }) => Effect.andThen(requireAdmin, passwords.resetLink({ id: params.id })),
    invites: () => Effect.andThen(requireAdmin, invites.pending),
    createInvite: Effect.fn(function*({ payload }) {
      const me = yield* requireAdmin
      if (payload.collectionId !== undefined) {
        const rows = yield* sql`SELECT 1 FROM collections WHERE id = ${payload.collectionId} AND personal_of IS NULL`
        if (rows.length === 0) return yield* new NotFound({ message: says("This collection does not exist") })
      }
      return yield* invites.create({
        email: payload.email,
        role: payload.role,
        by: me.id,
        collectionId: payload.collectionId,
        access: payload.role === "read" ? "read" : "edit"
      })
    }, Effect.catchTag("SqlError", Effect.die)),
    renewInvite: ({ params }) => Effect.andThen(requireAdmin, invites.renew(params.id)),
    cancelInvite: ({ params }) => Effect.andThen(requireAdmin, invites.cancel(params.id)),
    showInvite: Effect.fn(function*({ params }) {
      const row = yield* invites.show(params.token)
      return { from: row.from ?? says("An admin"), email: row.email, target: row.target, drawings: row.drawings, role: row.role, expiresAt: row.expiresAt }
    })
  })
})).pipe(Layer.provide([Access.layer, DbLayer, Invites.layer, Passwords.layer, Rooms.layer]))
