import { PgClient } from "@effect/sql-pg"
import { Context, Effect, Layer } from "effect"
import { CurrentCaller, Forbidden, NotFound, Unauthorized } from "../shared/Api.ts"
import { type Access as Level, allows, strongest } from "../shared/Domain.ts"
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

/** The rights one row gives, before any link: the workspace, then the drawing by itself. */
export interface Rights {
  readonly inWorkspace: Level | null
  readonly onDrawing: Level | null
}
export const levelOf = (rights: Rights, key: { readonly write: boolean } | null): Level | null =>
  cap(key, strongest(rights.inWorkspace, rights.onDrawing))

/** The workspace whose id is in this column, as the pages know it. A personal one goes by the name of its owner. */
export const workspaceOf = (sql: PgClient.PgClient, column: "c.workspace_id" | "l.workspace_id") =>
  sql`(SELECT json_build_object('id', w.id, 'name', coalesce(w.name, p.name), 'personal', w.personal_of IS NOT NULL)
    FROM workspaces w LEFT JOIN users p ON p.id = w.personal_of WHERE w.id = ${sql(column)})`

/** For lists, which read the rights of many drawings at once: `d` is the drawing and `c` its collection. */
export const rightsOn = (sql: PgClient.PgClient, userId: string | null) => ({
  columns: sql`wm.access AS in_workspace, dm.access AS on_drawing`,
  joins: sql`LEFT JOIN workspace_members wm ON wm.workspace_id = c.workspace_id AND wm.user_id = ${userId}
    LEFT JOIN drawing_members dm ON dm.drawing_id = d.id AND dm.user_id = ${userId}`,
  visible: sql`(wm.access IS NOT NULL OR dm.access IS NOT NULL)`
})

/**
 * The people this person has something in common with: a workspace or a drawing.
 * Nobody else on the instance is ever named to them.
 */
export const circleOf = (sql: PgClient.PgClient, userId: string) =>
  sql`(WITH mine AS (
      SELECT workspace_id FROM workspace_members WHERE user_id = ${userId}
    ), shown AS (
      SELECT d.id, c.workspace_id FROM drawings d JOIN collections c ON c.id = d.collection_id
      WHERE d.deleted_at IS NULL AND (c.workspace_id IN (SELECT workspace_id FROM mine)
        OR EXISTS (SELECT 1 FROM drawing_members m WHERE m.drawing_id = d.id AND m.user_id = ${userId}))
    ), places AS (SELECT workspace_id FROM mine UNION SELECT workspace_id FROM shown)
    SELECT user_id FROM workspace_members WHERE workspace_id IN (SELECT workspace_id FROM places)
    UNION SELECT user_id FROM drawing_members WHERE drawing_id IN (SELECT id FROM shown))`

/** The people who may open a drawing without its link. */
export const audienceOf = (sql: PgClient.PgClient, drawingId: string) =>
  sql`(SELECT w.user_id FROM drawings d JOIN collections c ON c.id = d.collection_id
      JOIN workspace_members w ON w.workspace_id = c.workspace_id WHERE d.id = ${drawingId}
    UNION SELECT user_id FROM drawing_members WHERE drawing_id = ${drawingId})`

/**
 * The only place that decides who may do what.
 *
 * Every person has a workspace of their own, whose id is theirs, and anybody may
 * make others with a name, to share. Whoever manages a workspace decides who
 * comes in. Others come by invitation: to the whole workspace, drafts included,
 * or to one drawing. Admins run the instance and see nothing more than
 * anybody else. A drawing in the trash is only reachable by those who may edit it.
 *
 * The caller is a request service on purpose.
 * @effect-expect-leaking CurrentCaller
 */
export class Access extends Context.Service<Access, {
  drawing(id: string, need: Level): Effect.Effect<DrawingAccess, NotFound | Forbidden | Unauthorized, CurrentCaller>
  collection(id: string, need: Level): Effect.Effect<Level, NotFound | Forbidden | Unauthorized, CurrentCaller>
  workspace(id: string, need: Level): Effect.Effect<Level, NotFound | Forbidden, CurrentCaller>
}>()("obstilidraw/Access") {
  static readonly layer = Layer.effect(
    Access,
    Effect.gen(function*() {
      const sql = yield* PgClient.PgClient

      const inCollection = Effect.fnUntraced(function*(id: string) {
        const { key, user } = yield* CurrentCaller
        if (user === null) return null
        if (key !== null && key.collectionId !== null && key.collectionId !== id) return null
        const rows = yield* sql<Rights>`SELECT w.access AS in_workspace, NULL AS on_drawing FROM collections c
          LEFT JOIN workspace_members w ON w.workspace_id = c.workspace_id AND w.user_id = ${user.id}
          WHERE c.id = ${id}`
        return rows[0] === undefined ? null : levelOf(rows[0], key)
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
          user === null || scoped ? null : cap(key, row.member)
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

      const workspace = Effect.fn("Access.workspace")(function*(id: string, need: Level) {
        const { key, user } = yield* CurrentCaller
        const rows = user === null || (key !== null && key.collectionId !== null) ? [] : yield* sql<Rights>`
          SELECT access AS in_workspace, NULL AS on_drawing FROM workspace_members WHERE workspace_id = ${id} AND user_id = ${user.id}`
        const access = rows[0] === undefined ? null : levelOf(rows[0], key)
        if (access === null) return yield* new NotFound({ message: says("This workspace does not exist or is not open to you") })
        if (!allows(access, need)) return yield* new Forbidden({ message: says("Your rights on this workspace do not allow this") })
        return access
      }, Effect.catchTag("SqlError", Effect.die))

      return Access.of({ drawing, collection, workspace })
    })
  ).pipe(Layer.provide(DbLayer))
}

/** A key that only reads never does more. */
const cap = (key: { readonly write: boolean } | null, access: Level | null): Level | null =>
  access !== null && key !== null && !key.write ? "read" : access
