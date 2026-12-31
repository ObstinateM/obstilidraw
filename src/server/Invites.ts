import { PgClient } from "@effect/sql-pg"
import { Context, Effect, Layer } from "effect"
import { Invalid, NotFound } from "../shared/Api.ts"
import type { Access as Level, Invite, Role } from "../shared/Domain.ts"
import { says } from "../shared/messages.ts"
import { AppConfig } from "./Config.ts"
import { sha256, token } from "./Crypto.ts"
import { DbLayer } from "./Db.ts"

export interface InviteRow {
  readonly id: string
  readonly email: string
  readonly role: Role
  readonly target: string | null
  readonly drawings: number
  readonly from: string | null
  readonly expiresAt: Date
}

/** Invitations are links: whoever holds one may join, the address only says who it was meant for. */
export class Invites extends Context.Service<Invites, {
  readonly pending: Effect.Effect<ReadonlyArray<Invite>>
  create(input: {
    readonly email: string
    readonly role: Role
    readonly by: string
    readonly collectionId?: string | undefined
    readonly drawingId?: string | undefined
    readonly access?: Level
  }): Effect.Effect<Invite, Invalid>
  renew(id: string): Effect.Effect<Invite, NotFound>
  cancel(id: string): Effect.Effect<void>
  show(token: string): Effect.Effect<InviteRow, NotFound>
  /** Role promised by the link, or by any pending invitation sent to this address. */
  promised(token: string | null, email: string | null): Effect.Effect<Role | null>
  /** Gives the user everything their invitations promised. */
  accept(userId: string, token: string | null, email: string | null): Effect.Effect<{ readonly drawingId: string | null }>
}>()("obstilidraw/Invites") {
  static readonly layer = Layer.effect(
    Invites,
    Effect.gen(function*() {
      const sql = yield* PgClient.PgClient
      const { publicUrl } = yield* AppConfig

      const select = sql`SELECT i.id, i.email, i.role, i.expires_at, u.name AS "from",
          coalesce(c.name, d.title) AS target,
          CASE WHEN i.drawing_id IS NOT NULL THEN 1 ELSE
            (SELECT count(*)::int FROM drawings x WHERE x.collection_id = i.collection_id AND x.deleted_at IS NULL) END AS drawings
        FROM invites i LEFT JOIN users u ON u.id = i.created_by
        LEFT JOIN collections c ON c.id = i.collection_id LEFT JOIN drawings d ON d.id = i.drawing_id`

      const one = Effect.fnUntraced(function*(id: string, value: string) {
        const rows = yield* sql<InviteRow>`${select} WHERE i.id = ${id}`
        const row = rows[0]!
        return { id, email: row.email, role: row.role, target: row.target, expiresAt: row.expiresAt, url: `${publicUrl}/invitation/${value}` }
      })

      return Invites.of({
        pending: sql<InviteRow>`${select} WHERE i.accepted_at IS NULL ORDER BY i.created_at DESC`.pipe(
          Effect.map((rows) => rows.map((r): Invite => ({ id: r.id, email: r.email, role: r.role, target: r.target, expiresAt: r.expiresAt, url: null }))),
          Effect.orDie
        ),
        create: Effect.fn("Invites.create")(function*(input) {
          const email = input.email.trim().toLowerCase()
          if (!/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 200) return yield* new Invalid({ message: says("This address is not valid") })
          const known = yield* sql`SELECT 1 FROM users WHERE lower(email) = ${email}`
          if (known.length > 0) return yield* new Invalid({ message: says("This person already has an account") })
          const id = crypto.randomUUID()
          const value = token(24)
          yield* sql`INSERT INTO invites (id, token_hash, email, role, collection_id, drawing_id, access, created_by, expires_at)
            VALUES (${id}, ${sha256(value)}, ${email}, ${input.role}, ${input.collectionId ?? null}, ${input.drawingId ?? null},
              ${input.access ?? "edit"}, ${input.by}, now() + interval '7 days')`
          return yield* one(id, value)
        }, Effect.catchTag("SqlError", Effect.die)),
        renew: Effect.fn("Invites.renew")(function*(id) {
          const value = token(24)
          const rows = yield* sql`UPDATE invites SET token_hash = ${sha256(value)}, expires_at = now() + interval '7 days'
            WHERE id = ${id} AND accepted_at IS NULL RETURNING id`
          if (rows.length === 0) return yield* new NotFound({ message: says("This invitation is no longer pending") })
          return yield* one(id, value)
        }, Effect.catchTag("SqlError", Effect.die)),
        cancel: (id) => sql`DELETE FROM invites WHERE id = ${id} AND accepted_at IS NULL`.pipe(Effect.asVoid, Effect.orDie),
        show: Effect.fn("Invites.show")(function*(value) {
          const rows = yield* sql<InviteRow>`${select} WHERE i.token_hash = ${sha256(value)} AND i.accepted_at IS NULL AND i.expires_at > now()`
          if (rows[0] === undefined) return yield* new NotFound({ message: says("This invitation has expired or was already used") })
          return rows[0]
        }, Effect.catchTag("SqlError", Effect.die)),
        promised: Effect.fn("Invites.promised")(function*(value, email) {
          const rows = yield* sql<{ role: Role }>`SELECT role FROM invites
            WHERE accepted_at IS NULL AND expires_at > now()
              AND (token_hash = ${value === null ? "" : sha256(value)} OR email = ${email?.toLowerCase() ?? ""})
            ORDER BY token_hash = ${value === null ? "" : sha256(value)} DESC, created_at DESC LIMIT 1`
          return rows[0]?.role ?? null
        }, Effect.orDie),
        accept: Effect.fn("Invites.accept")(function*(userId, value, email) {
          const rows = yield* sql<{ collectionId: string | null; drawingId: string | null; access: Level }>`
            UPDATE invites SET accepted_at = now() WHERE accepted_at IS NULL AND expires_at > now()
              AND (token_hash = ${value === null ? "" : sha256(value)} OR email = ${email?.toLowerCase() ?? ""})
            RETURNING collection_id, drawing_id, access`
          for (const r of rows) {
            if (r.collectionId !== null) {
              yield* sql`INSERT INTO collection_members (collection_id, user_id, access)
                VALUES (${r.collectionId}, ${userId}, ${r.access === "comment" ? "read" : r.access}) ON CONFLICT DO NOTHING`
            }
            if (r.drawingId !== null) {
              yield* sql`INSERT INTO drawing_members (drawing_id, user_id, access)
                VALUES (${r.drawingId}, ${userId}, ${r.access}) ON CONFLICT DO NOTHING`
            }
          }
          return { drawingId: rows.find((r) => r.drawingId !== null)?.drawingId ?? null }
        }, sql.withTransaction, Effect.orDie)
      })
    })
  ).pipe(Layer.provide(DbLayer))
}
