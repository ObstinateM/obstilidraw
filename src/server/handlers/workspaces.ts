import { PgClient } from "@effect/sql-pg"
import { Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api, CurrentCaller, Forbidden, Invalid, NotFound } from "../../shared/Api.ts"
import { type Access as Level, allows, type Member, type Person, type Workspace } from "../../shared/Domain.ts"
import { says } from "../../shared/messages.ts"
import { Access, levelOf, type Rights } from "../Access.ts"
import { DbLayer } from "../Db.ts"
import { requireInPerson, requireUser } from "../Identity.ts"
import { Invites } from "../Invites.ts"
import { Rooms } from "../Rooms.ts"

/** The workspaces of the caller and their people. A personal one has the id of its owner. */
export const WorkspacesHandlers = HttpApiBuilder.group(Api, "workspaces", Effect.fn(function*(handlers) {
  const sql = yield* PgClient.PgClient
  const access = yield* Access
  const invites = yield* Invites
  const rooms = yield* Rooms

  const list = Effect.fnUntraced(function*() {
    const user = yield* requireUser()
    const { key } = yield* CurrentCaller
    if (key !== null && key.collectionId !== null) return []
    const rows = yield* sql<Rights & Omit<Workspace, "access">>`
      SELECT w.id, coalesce(w.name, p.name) AS name, w.personal_of IS NOT NULL AS personal, m.access AS in_workspace, NULL AS on_drawing,
        (SELECT count(*)::int FROM workspace_members x JOIN users u ON u.id = x.user_id WHERE x.workspace_id = w.id AND NOT u.disabled) AS members
      FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id LEFT JOIN users p ON p.id = w.personal_of
      WHERE m.user_id = ${user.id}
      ORDER BY w.id <> ${user.id}, w.personal_of IS NOT NULL, lower(coalesce(w.name, p.name)), w.id`
    return rows.map((r): Workspace => ({ id: r.id, name: r.name, personal: r.personal, access: levelOf(r, key) ?? "read", members: r.members }))
  })

  const manager = Effect.fnUntraced(function*(id: string) {
    const user = yield* requireInPerson
    if (!allows(yield* access.workspace(id, "read"), "manage")) {
      return yield* new Forbidden({ message: says("Only the people who manage the workspace can do this") })
    }
    return user
  })

  /** For what a personal workspace never goes through. */
  const managerOfShared = Effect.fnUntraced(function*(id: string) {
    yield* manager(id)
    const rows = yield* sql`SELECT 1 FROM workspaces WHERE id = ${id} AND personal_of IS NOT NULL`
    if (rows.length > 0) return yield* new Invalid({ message: says("A personal workspace goes by the name of its owner, and stays") })
  })

  /** Everybody connected to a drawing of the workspace goes through the access check again. */
  const recheckAll = Effect.fnUntraced(function*(id: string) {
    const open = Array.from((yield* rooms.online).keys())
    if (open.length === 0) return
    const rows = yield* sql<{ id: string }>`SELECT d.id FROM drawings d JOIN collections c ON c.id = d.collection_id
      WHERE c.workspace_id = ${id} AND ${sql.in("d.id", open)}`
    yield* Effect.forEach(rows, (r) => rooms.recheck(r.id), { discard: true })
  })

  /** Lets somebody in, changes what they may do or, with null, takes them out. A workspace always keeps somebody to manage it. */
  const put = Effect.fnUntraced(function*(id: string, person: string, level: Level | null) {
    yield* sql.withTransaction(Effect.gen(function*() {
      // Two managers leaving at the same time wait for each other here.
      const [place] = yield* sql<{ personal: boolean }>`SELECT personal_of IS NOT NULL AS personal FROM workspaces WHERE id = ${id} FOR UPDATE`
      if (place?.personal === true && (person === id || level === "manage")) {
        return yield* new Invalid({ message: says("A personal workspace keeps its owner, and nobody else manages it") })
      }
      if (level !== "manage") {
        const rows = yield* sql<{ userId: string }>`SELECT m.user_id FROM workspace_members m JOIN users u ON u.id = m.user_id
          WHERE m.workspace_id = ${id} AND m.access = 'manage' AND (NOT u.disabled OR u.id = ${person})`
        if (rows.length === 1 && rows[0]!.userId === person) {
          return yield* new Invalid({ message: says("Give somebody else the right to manage this workspace first") })
        }
        // The links they sent would let them back in, or others they no longer answer for.
        yield* sql`DELETE FROM invites WHERE accepted_at IS NULL AND created_by = ${person} AND (workspace_id = ${id}
          OR (${!allows(level, "edit")} AND drawing_id IN (SELECT d.id FROM drawings d JOIN collections c ON c.id = d.collection_id WHERE c.workspace_id = ${id})))`
      }
      // What is theirs leaves with them.
      if (level === null) yield* sql`UPDATE libraries SET workspace_id = NULL WHERE workspace_id = ${id} AND owner_id = ${person}`
      yield* level === null
        ? sql`DELETE FROM workspace_members WHERE workspace_id = ${id} AND user_id = ${person}`
        : sql`INSERT INTO workspace_members (workspace_id, user_id, access) VALUES (${id}, ${person}, ${level})
            ON CONFLICT (workspace_id, user_id) DO UPDATE SET access = excluded.access`
    }))
    yield* recheckAll(id)
  })

  return handlers.handleAll({
    list: () => list().pipe(Effect.catchTag("SqlError", Effect.die)),
    create: Effect.fn(function*({ payload }) {
      const user = yield* requireInPerson
      const id = crypto.randomUUID()
      yield* sql.withTransaction(Effect.gen(function*() {
        yield* sql`INSERT INTO workspaces (id, name) VALUES (${id}, ${payload.name})`
        yield* sql`INSERT INTO workspace_members (workspace_id, user_id, access) VALUES (${id}, ${user.id}, 'manage')`
        // Drawings live in collections: without one, there would be nowhere to start.
        yield* sql`INSERT INTO collections (id, name, workspace_id, created_by) VALUES (${crypto.randomUUID()}, ${says("General")}, ${id}, ${user.id})`
      }))
      return (yield* list()).find((w) => w.id === id)!
    }, Effect.catchTag("SqlError", Effect.die)),
    rename: Effect.fn(function*({ params, payload }) {
      yield* managerOfShared(params.id)
      yield* sql`UPDATE workspaces SET name = ${payload.name} WHERE id = ${params.id}`
    }, Effect.catchTag("SqlError", Effect.die)),
    remove: Effect.fn(function*({ params }) {
      yield* managerOfShared(params.id)
      yield* sql.withTransaction(Effect.gen(function*() {
        // Nobody can add a collection or a drawing until this is over.
        yield* sql`SELECT 1 FROM workspaces WHERE id = ${params.id} FOR UPDATE`
        yield* sql`SELECT 1 FROM collections WHERE workspace_id = ${params.id} FOR UPDATE`
        const left = yield* sql`SELECT 1 FROM drawings d JOIN collections c ON c.id = d.collection_id WHERE c.workspace_id = ${params.id} LIMIT 1`
        if (left.length > 0) return yield* new Invalid({ message: says("Move or delete its drawings first, those in the trash included") })
        yield* sql`DELETE FROM workspaces WHERE id = ${params.id}`
      }))
    }, Effect.catchTag("SqlError", Effect.die)),
    members: Effect.fn(function*({ params }) {
      yield* requireUser()
      yield* access.workspace(params.id, "read")
      const rows = yield* sql<Person & { email: string; access: Level }>`
        SELECT u.id, u.name, u.color, u.email, m.access FROM workspace_members m JOIN users u ON u.id = m.user_id
        WHERE m.workspace_id = ${params.id} AND (NOT u.disabled OR u.id = ${params.id})
        ORDER BY u.id <> ${params.id}, m.access <> 'manage', lower(u.name)`
      return rows.map((r): Member => ({
        user: { id: r.id, name: r.name, color: r.color },
        email: r.email,
        access: r.access,
        inherited: r.id === params.id
      }))
    }, Effect.catchTag("SqlError", Effect.die)),
    invite: Effect.fn(function*({ params, payload }) {
      const user = yield* manager(params.id)
      const known = yield* invites.known(payload.email)
      if (known === user.id) return yield* new Invalid({ message: says("You are already in this workspace") })
      if (known !== null) {
        yield* put(params.id, known, payload.access)
        return { invite: null }
      }
      return { invite: yield* invites.create({ email: payload.email, by: user.id, workspaceId: params.id, access: payload.access }) }
    }, Effect.catchTag("SqlError", Effect.die)),
    setMember: Effect.fn(function*({ params, payload }) {
      yield* manager(params.id)
      const rows = yield* sql`SELECT 1 FROM workspace_members WHERE workspace_id = ${params.id} AND user_id = ${params.user}`
      if (rows.length === 0) return yield* new NotFound({ message: says("This account does not exist") })
      yield* put(params.id, params.user, payload.access)
    }, Effect.catchTag("SqlError", Effect.die)),
    removeMember: Effect.fn(function*({ params }) {
      // Anybody may leave a workspace.
      if ((yield* requireInPerson).id === params.user) yield* access.workspace(params.id, "read")
      else yield* manager(params.id)
      yield* put(params.id, params.user, null)
    }, Effect.catchTag("SqlError", Effect.die))
  })
})).pipe(Layer.provide([DbLayer, Access.layer, Invites.layer, Rooms.layer]))
