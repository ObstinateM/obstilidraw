import { PgClient } from "@effect/sql-pg"
import { Context, Effect, Layer } from "effect"
import { CurrentCaller, Forbidden, NotFound, Unauthorized } from "../shared/Api.ts"
import { type Access as Level, allows, type Role, strongest } from "../shared/Domain.ts"
import { says } from "../shared/messages.ts"
import { DbLayer } from "./Db.ts"

export interface DrawingAccess {
  readonly id: string
  readonly collectionId: string
  readonly access: Level
  readonly guestComments: boolean
  /** What this person may do without the link they may be holding. */
  readonly own: Level | null
  /** The link gives them more than they have by themselves. */
  readonly viaLink: boolean
}

/**
 * The only place that decides who may do what.
 *
 * A reader of the instance never gets more than commenting, whatever the
 * collection says. Admins manage every team collection, but never see the
 * drafts of somebody else. A drawing in the trash is only reachable by the
 * people who may edit it.
 *
 * The caller is a request service on purpose.
 * @effect-expect-leaking CurrentCaller
 */
export class Access extends Context.Service<Access, {
  drawing(id: string, need: Level): Effect.Effect<DrawingAccess, NotFound | Forbidden | Unauthorized, CurrentCaller>
  collection(id: string, need: Level): Effect.Effect<Level, NotFound | Forbidden | Unauthorized, CurrentCaller>
}>()("obstilidraw/Access") {
  static readonly layer = Layer.effect(
    Access,
    Effect.gen(function*() {
      const sql = yield* PgClient.PgClient

      const inCollection = Effect.fnUntraced(function*(id: string) {
        const { key, user } = yield* CurrentCaller
        if (user === null) return null
        if (key !== null && key.collectionId !== null && key.collectionId !== id) return null
        const rows = yield* sql<{ personalOf: string | null; teamAccess: "read" | "edit" | null; access: Level | null }>`
          SELECT c.personal_of, c.team_access, m.access FROM collections c
          LEFT JOIN collection_members m ON m.collection_id = c.id AND m.user_id = ${user.id}
          WHERE c.id = ${id}`
        const row = rows[0]
        if (row === undefined) return null
        if (row.personalOf !== null) return cap(user.role, key, row.personalOf === user.id ? "manage" : null)
        return cap(user.role, key, speak(strongest(user.role === "admin" ? "manage" : null, row.teamAccess, row.access)))
      })

      const drawing = Effect.fn("Access.drawing")(function*(id: string, need: Level) {
        const { key, link, user } = yield* CurrentCaller
        const missing = new NotFound({ message: says("This drawing does not exist or is not open to you") })
        const rows = yield* sql<{
          collectionId: string
          deleted: boolean
          member: Level | null
          linkId: string | null
          linkAccess: Level | null
          guestComments: boolean | null
          passwordHash: string | null
        }>`
          SELECT d.collection_id, d.deleted_at IS NOT NULL AS deleted, m.access AS member,
            l.id AS link_id, l.access AS link_access, l.guest_comments, l.password_hash
          FROM drawings d
          LEFT JOIN drawing_members m ON m.drawing_id = d.id AND m.user_id = ${user?.id ?? null}
          LEFT JOIN share_links l ON l.drawing_id = d.id AND l.token = ${link?.token ?? null}
            AND (l.expires_at IS NULL OR l.expires_at > now())
          WHERE d.id = ${id}`
        const row = rows[0]
        if (row === undefined) return yield* missing
        const scoped = key !== null && key.collectionId !== null && key.collectionId !== row.collectionId
        const own = strongest(
          yield* inCollection(row.collectionId),
          user === null || scoped ? null : cap(user.role, key, row.member)
        )
        const unlocked = row.linkId !== null && link !== null &&
          (row.passwordHash === null || link.unlocked(row.linkId, row.passwordHash))
        // "May comment" is a switch of its own, next to what the link opens.
        const open = row.linkAccess === "read" && row.guestComments === true ? "comment" : row.linkAccess
        const linked = unlocked && !row.deleted ? open : null
        const access = strongest(own, linked)
        if (access === null || (row.deleted && !allows(own, "edit"))) return yield* missing
        const guestComments = user !== null || (unlocked && row.guestComments === true)
        if (!allows(access, need) || (need === "comment" && user === null && !guestComments)) {
          return yield* user === null
            ? new Unauthorized({ message: says("Sign in to do this") })
            : new Forbidden({ message: says("Your rights on this drawing do not allow this") })
        }
        return { id, collectionId: row.collectionId, access, guestComments, own, viaLink: !allows(own, access) }
      }, Effect.catchTag("SqlError", Effect.die))

      const collection = Effect.fn("Access.collection")(function*(id: string, need: Level) {
        const access = yield* inCollection(id)
        if (access === null) return yield* new NotFound({ message: says("This collection does not exist or is not open to you") })
        if (!allows(access, need)) return yield* new Forbidden({ message: says("Your rights on this collection do not allow this") })
        return access
      }, Effect.catchTag("SqlError", Effect.die))

      return Access.of({ drawing, collection })
    })
  ).pipe(Layer.provide(DbLayer))
}

/** Being in a collection is enough to comment: looking without a word is for links and single drawings. */
const speak = (access: Level | null): Level | null => (access === "read" ? "comment" : access)

const cap = (role: Role, key: { readonly write: boolean } | null, access: Level | null): Level | null => {
  if (access === null) return null
  if (key !== null && !key.write) return "read"
  return role === "read" && allows(access, "edit") ? "comment" : access
}
