import { PgClient } from "@effect/sql-pg"
import { Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api, CurrentCaller, Forbidden, Invalid, NotFound } from "../../shared/Api.ts"
import { type Access as Level, allows, type Member, type Person, type ShareLink, strongest } from "../../shared/Domain.ts"
import { says } from "../../shared/messages.ts"
import { Access } from "../Access.ts"
import { hashPassword, token } from "../Crypto.ts"
import { DbLayer } from "../Db.ts"
import { requireUser } from "../Identity.ts"
import { Invites } from "../Invites.ts"
import { Rooms } from "../Rooms.ts"

export const SharingHandlers = HttpApiBuilder.group(Api, "sharing", Effect.fn(function*(handlers) {
  const sql = yield* PgClient.PgClient
  const access = yield* Access
  const invites = yield* Invites
  const rooms = yield* Rooms

  interface LinkRow {
    readonly id: string
    readonly drawingId: string
    readonly token: string
    readonly access: "read" | "comment" | "edit"
    readonly guestComments: boolean
    readonly passwordHash: string | null
    readonly expiresAt: Date | null
  }
  const toLink = (r: LinkRow): ShareLink => ({
    id: r.id, token: r.token, access: r.access, guestComments: r.guestComments, hasPassword: r.passwordHash !== null, expiresAt: r.expiresAt
  })

  /** Sharing is for people of the instance: an edit link does not let a guest open the door wider. */
  const mayShare = Effect.fnUntraced(function*(id: string) {
    const user = yield* requireUser("write")
    const at = yield* access.drawing(id, "edit")
    if (at.viaLink) return yield* new Forbidden({ message: says("Ask someone in the team to share this drawing") })
    return { user, at }
  })

  /** Somebody who may only edit cannot lower or remove a person who manages the drawing. */
  const mayTouch = Effect.fnUntraced(function*(id: string, member: string, at: Level) {
    const rows = yield* sql<{ access: Level }>`SELECT access FROM drawing_members WHERE drawing_id = ${id} AND user_id = ${member}`
    if (rows[0] !== undefined && !allows(at, rows[0].access)) {
      return yield* new Forbidden({ message: says("This person has more rights than you on this drawing") })
    }
  })

  return handlers.handleAll({
    members: Effect.fn(function*({ params }) {
      yield* requireUser()
      yield* access.drawing(params.id, "read")
      const rows = yield* sql<Person & {
        email: string; role: string; own: Level | null; inCollection: Level | null; teamAccess: Level | null; personalOf: string | null
      }>`
        SELECT u.id, u.name, u.color, u.email, u.role, dm.access AS own, cm.access AS in_collection, c.team_access, c.personal_of
        FROM drawings d JOIN collections c ON c.id = d.collection_id CROSS JOIN users u
        LEFT JOIN drawing_members dm ON dm.drawing_id = d.id AND dm.user_id = u.id
        LEFT JOIN collection_members cm ON cm.collection_id = c.id AND cm.user_id = u.id
        WHERE d.id = ${params.id} AND NOT u.disabled ORDER BY lower(u.name)`
      return rows.flatMap((r): Array<Member> => {
        const manages = r.personalOf === null ? r.role === "admin" : r.personalOf === r.id
        const inherited = manages ? "manage" as const : r.personalOf === null ? strongest(r.inCollection, r.teamAccess) : null
        const level = strongest(inherited, r.own)
        if (level === null) return []
        return [{
          user: { id: r.id, name: r.name, color: r.color },
          email: r.email,
          access: level,
          inherited: r.own === null || (inherited !== null && allows(inherited, r.own))
        }]
      })
    }, Effect.catchTag("SqlError", Effect.die)),
    invite: Effect.fn(function*({ params, payload }) {
      const { at, user } = yield* mayShare(params.id)
      const email = payload.email.trim().toLowerCase()
      const known = yield* sql<{ id: string }>`SELECT id FROM users WHERE lower(email) = ${email} AND NOT disabled`
      if (known[0] !== undefined) {
        yield* mayTouch(params.id, known[0].id, at.access)
        yield* sql`INSERT INTO drawing_members (drawing_id, user_id, access) VALUES (${params.id}, ${known[0].id}, ${payload.access})
          ON CONFLICT (drawing_id, user_id) DO UPDATE SET access = excluded.access`
        yield* rooms.recheck(params.id)
        return { invite: null }
      }
      if (user.role !== "admin") {
        return yield* new Forbidden({ message: says("This person has no account: ask an admin to invite them, or send them the public link") })
      }
      return {
        invite: yield* invites.create({
          email, role: payload.access === "edit" ? "edit" : "read", by: user.id, drawingId: params.id, access: payload.access
        })
      }
    }, Effect.catchTag("SqlError", Effect.die)),
    setMember: Effect.fn(function*({ params, payload }) {
      const { at } = yield* mayShare(params.id)
      if (!allows(at.access, payload.access)) return yield* new Forbidden({ message: says("You cannot give more rights than your own") })
      yield* mayTouch(params.id, params.user, at.access)
      yield* sql`INSERT INTO drawing_members (drawing_id, user_id, access) VALUES (${params.id}, ${params.user}, ${payload.access})
        ON CONFLICT (drawing_id, user_id) DO UPDATE SET access = excluded.access`
      yield* rooms.recheck(params.id)
    }, Effect.catchTag("SqlError", Effect.die)),
    removeMember: Effect.fn(function*({ params }) {
      const user = yield* requireUser("write")
      // Anybody may leave a drawing they were invited to.
      if (user.id !== params.user) {
        const { at } = yield* mayShare(params.id)
        yield* mayTouch(params.id, params.user, at.access)
      }
      const gone = yield* sql`DELETE FROM drawing_members WHERE drawing_id = ${params.id} AND user_id = ${params.user} RETURNING user_id`
      if (gone.length > 0) yield* rooms.recheck(params.id)
    }, Effect.catchTag("SqlError", Effect.die)),
    link: Effect.fn(function*({ params }) {
      yield* mayShare(params.id)
      const rows = yield* sql<LinkRow>`SELECT * FROM share_links WHERE drawing_id = ${params.id}`
      return rows[0] === undefined ? null : toLink(rows[0])
    }, Effect.catchTag("SqlError", Effect.die)),
    setLink: Effect.fn(function*({ params, payload }) {
      const { user } = yield* mayShare(params.id)
      if (payload.expiresAt !== null && payload.expiresAt.getTime() < Date.now()) {
        return yield* new Invalid({ message: says("The expiry date is already past") })
      }
      const password = typeof payload.password === "string" ? yield* hashPassword(payload.password) : null
      const keep = payload.password === undefined
      const rows = yield* sql<LinkRow>`
        INSERT INTO share_links (id, drawing_id, token, access, guest_comments, password_hash, expires_at, created_by)
        VALUES (${crypto.randomUUID()}, ${params.id}, ${token(18)}, ${payload.access}, ${payload.guestComments}, ${password}, ${payload.expiresAt}, ${user.id})
        ON CONFLICT (drawing_id) DO UPDATE SET access = excluded.access, guest_comments = excluded.guest_comments, expires_at = excluded.expires_at,
          password_hash = CASE WHEN ${keep} THEN share_links.password_hash ELSE excluded.password_hash END
        RETURNING *`
      yield* rooms.recheck(params.id)
      return toLink(rows[0]!)
    }, Effect.catchTag("SqlError", Effect.die)),
    revokeLink: Effect.fn(function*({ params }) {
      yield* mayShare(params.id)
      yield* sql`DELETE FROM share_links WHERE drawing_id = ${params.id}`
      yield* rooms.recheck(params.id)
    }, Effect.catchTag("SqlError", Effect.die)),
    openLink: Effect.fn(function*({ params }) {
      const { link } = yield* CurrentCaller
      const rows = yield* sql<LinkRow>`SELECT l.* FROM share_links l JOIN drawings d ON d.id = l.drawing_id
        WHERE l.token = ${params.token} AND d.deleted_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > now())`
      const row = rows[0]
      if (row === undefined) return yield* new NotFound({ message: says("This link has expired or was revoked") })
      const locked = row.passwordHash !== null && !(link?.token === row.token && link.unlocked(row.id, row.passwordHash))
      return { drawingId: locked ? null : row.drawingId, locked, access: row.access, guestComments: row.guestComments }
    }, Effect.catchTag("SqlError", Effect.die))
  })
})).pipe(Layer.provide([DbLayer, Access.layer, Invites.layer, Rooms.layer]))
