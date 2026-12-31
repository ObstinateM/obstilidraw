import { PgClient } from "@effect/sql-pg"
import { Context, Effect, Layer } from "effect"
import { Invalid, NotFound } from "../shared/Api.ts"
import type { Invite, LinkAccess, Role, User } from "../shared/Domain.ts"
import { says } from "../shared/messages.ts"
import { AppConfig } from "./Config.ts"
import { sha256, token } from "./Crypto.ts"
import { DbLayer } from "./Db.ts"

export interface InviteRow extends Omit<Invite, "url"> {
  readonly from: string | null
  /** Title of the drawing, or name of the workspace when it has one of its own. */
  readonly target: string | null
}

/**
 * Invitations are links: whoever holds one may join, the address only says who
 * it was meant for. Anybody may invite to what is theirs, and the person who
 * comes gets an account, with a workspace of their own.
 */
export class Invites extends Context.Service<Invites, {
  /** Those this person sent, or that open something of theirs. */
  pending(user: User): Effect.Effect<ReadonlyArray<Invite>>
  /** The account behind an address, or null. */
  known(email: string): Effect.Effect<string | null>
  create(input: {
    readonly email: string
    readonly by: string
    readonly role?: Role
    readonly workspaceId?: string
    readonly drawingId?: string
    readonly access?: LinkAccess
  }): Effect.Effect<Invite, Invalid>
  renew(id: string, user: User): Effect.Effect<Invite, NotFound>
  cancel(id: string, user: User): Effect.Effect<void>
  show(token: string): Effect.Effect<InviteRow, NotFound>
  /** Role promised by the link, or by any pending invitation sent to this address. */
  promised(token: string | null, email: string | null): Effect.Effect<Role | null>
  /** Gives the user everything their invitations promised, and the page that shows it. */
  accept(userId: string, token: string | null, email: string | null): Effect.Effect<{ readonly to: string | null }>
}>()("obstilidraw/Invites") {
  static readonly layer = Layer.effect(
    Invites,
    Effect.gen(function*() {
      const sql = yield* PgClient.PgClient
      const { publicUrl } = yield* AppConfig

      const select = sql`SELECT i.id, i.email, i.role, i.drawing_id, i.workspace_id, i.access, i.expires_at,
          u.name AS "from", coalesce(d.title, w.name) AS target
        FROM invites i LEFT JOIN users u ON u.id = i.created_by
        LEFT JOIN workspaces w ON w.id = i.workspace_id
        LEFT JOIN drawings d ON d.id = i.drawing_id LEFT JOIN collections c ON c.id = d.collection_id`

      const toInvite = (r: InviteRow, url: string | null): Invite => ({
        id: r.id, email: r.email, role: r.role, drawingId: r.drawingId, workspaceId: r.workspaceId, access: r.access, expiresAt: r.expiresAt, url
      })

      /** Whoever manages a workspace also holds the invitations others sent to it and to its drawings. Admins hold those that only open an account. */
      const held = (user: User) =>
        sql`i.accepted_at IS NULL AND (i.role = 'member' OR ${user.role === "admin"}) AND (i.created_by = ${user.id}
          OR EXISTS (SELECT 1 FROM workspace_members m WHERE m.user_id = ${user.id} AND m.access = 'manage' AND m.workspace_id IN (i.workspace_id, c.workspace_id))
          OR (${user.role === "admin"} AND i.workspace_id IS NULL AND i.drawing_id IS NULL))`

      /** An invitation is worth nothing once the account that sent it is disabled. */
      const alive = sql`accepted_at IS NULL AND expires_at > now()
        AND NOT EXISTS (SELECT 1 FROM users s WHERE s.id = invites.created_by AND s.disabled)`

      const address = (email: string) => email.trim().toLowerCase()

      const one = Effect.fnUntraced(function*(id: string, value: string) {
        const rows = yield* sql<InviteRow>`${select} WHERE i.id = ${id}`
        return toInvite(rows[0]!, `${publicUrl}/invitation/${value}`)
      })

      return Invites.of({
        pending: (user) =>
          sql<InviteRow>`${select} WHERE ${held(user)} ORDER BY i.created_at DESC`.pipe(
            Effect.map((rows) => rows.map((r) => toInvite(r, null))),
            Effect.orDie
          ),
        known: (email) =>
          sql<{ id: string }>`SELECT id FROM users WHERE lower(email) = ${address(email)}`.pipe(Effect.map((rows) => rows[0]?.id ?? null), Effect.orDie),
        create: Effect.fn("Invites.create")(function*(input) {
          const email = address(input.email)
          if (!/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 200) return yield* new Invalid({ message: says("This address is not valid") })
          const known = yield* sql`SELECT 1 FROM users WHERE lower(email) = ${email}`
          if (known.length > 0) return yield* new Invalid({ message: says("This person already has an account") })
          const [drawingId, workspaceId] = [input.drawingId ?? null, input.workspaceId ?? null]
          const id = crypto.randomUUID()
          const value = token(24)
          yield* sql.withTransaction(Effect.gen(function*() {
            // Inviting somebody again to the same place replaces the first link, and its rights.
            yield* sql`DELETE FROM invites WHERE accepted_at IS NULL AND email = ${email}
              AND (drawing_id = ${drawingId}::uuid OR workspace_id = ${workspaceId}::uuid)`
            yield* sql`INSERT INTO invites (id, token_hash, email, role, workspace_id, drawing_id, access, created_by, expires_at)
              VALUES (${id}, ${sha256(value)}, ${email}, ${input.role ?? "member"}, ${workspaceId}, ${drawingId},
                ${input.access ?? "edit"}, ${input.by}, now() + interval '7 days')`
          }))
          return yield* one(id, value)
        }, Effect.catchTag("SqlError", Effect.die)),
        renew: Effect.fn("Invites.renew")(function*(id, user) {
          const value = token(24)
          const rows = yield* sql`UPDATE invites SET token_hash = ${sha256(value)}, expires_at = now() + interval '7 days'
            WHERE id IN (SELECT id FROM (${select} WHERE i.id = ${id} AND ${held(user)}) h) RETURNING id`
          if (rows.length === 0) return yield* new NotFound({ message: says("This invitation is no longer pending") })
          return yield* one(id, value)
        }, Effect.catchTag("SqlError", Effect.die)),
        cancel: (id, user) =>
          sql`DELETE FROM invites WHERE id IN (SELECT id FROM (${select} WHERE i.id = ${id} AND ${held(user)}) h)`.pipe(Effect.asVoid, Effect.orDie),
        show: Effect.fn("Invites.show")(function*(value) {
          const rows = yield* sql<InviteRow>`${select} WHERE i.id IN (SELECT id FROM invites WHERE token_hash = ${sha256(value)} AND ${alive})`
          if (rows[0] === undefined) return yield* new NotFound({ message: says("This invitation has expired or was already used") })
          return rows[0]
        }, Effect.catchTag("SqlError", Effect.die)),
        promised: Effect.fn("Invites.promised")(function*(value, email) {
          const rows = yield* sql<{ role: Role }>`SELECT role FROM invites
            WHERE ${alive} AND (token_hash = ${value === null ? "" : sha256(value)} OR email = ${email?.toLowerCase() ?? ""})
            ORDER BY token_hash = ${value === null ? "" : sha256(value)} DESC, created_at DESC LIMIT 1`
          return rows[0]?.role ?? null
        }, Effect.orDie),
        accept: Effect.fn("Invites.accept")(function*(userId, value, email) {
          const rows = yield* sql<{ workspaceId: string | null; drawingId: string | null; access: LinkAccess }>`
            UPDATE invites SET accepted_at = now()
            WHERE ${alive} AND (token_hash = ${value === null ? "" : sha256(value)} OR email = ${email?.toLowerCase() ?? ""})
            RETURNING workspace_id, drawing_id, access`
          for (const r of rows) {
            if (r.workspaceId !== null) {
              yield* sql`INSERT INTO workspace_members (workspace_id, user_id, access)
                VALUES (${r.workspaceId}, ${userId}, ${r.access}) ON CONFLICT DO NOTHING`
            }
            if (r.drawingId !== null) {
              yield* sql`INSERT INTO drawing_members (drawing_id, user_id, access)
                VALUES (${r.drawingId}, ${userId}, ${r.access}) ON CONFLICT DO NOTHING`
            }
          }
          const drawing = rows.find((r) => r.drawingId !== null)?.drawingId
          if (drawing != null) return { to: `/d/${drawing}` }
          const workspace = rows.find((r) => r.workspaceId !== null)?.workspaceId
          if (workspace == null) return { to: null }
          // Where something happened last, so that the first page is not an empty one.
          const places = yield* sql<{ id: string }>`SELECT c.id FROM collections c
            LEFT JOIN drawings d ON d.collection_id = c.id AND d.deleted_at IS NULL
            WHERE c.workspace_id = ${workspace} GROUP BY c.id ORDER BY max(d.updated_at) DESC NULLS LAST, c.personal_of IS NULL LIMIT 1`
          return { to: places[0] === undefined ? null : `/c/${places[0].id}` }
        }, sql.withTransaction, Effect.orDie)
      })
    })
  ).pipe(Layer.provide(DbLayer))
}
