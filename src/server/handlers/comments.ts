import { PgClient } from "@effect/sql-pg"
import { Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api, CurrentCaller, Forbidden, Invalid, NotFound } from "../../shared/Api.ts"
import { allows, type Comment, type Person, type Thread } from "../../shared/Domain.ts"
import { colorFor, fold } from "../../shared/elements.ts"
import { says } from "../../shared/messages.ts"
import { Access, audienceOf } from "../Access.ts"
import { DbLayer } from "../Db.ts"
import { Rooms } from "../Rooms.ts"

const MAX_THREADS = 2000
const MAX_REPLIES = 500

export const CommentsHandlers = HttpApiBuilder.group(Api, "comments", Effect.fn(function*(handlers) {
  const sql = yield* PgClient.PgClient
  const access = yield* Access
  const rooms = yield* Rooms

  const list = Effect.fnUntraced(function*(drawingId: string, only: string | null = null) {
    const { user } = yield* CurrentCaller
    const threads = yield* sql<Omit<Thread, "comments">>`
      SELECT t.id, t.x, t.y, t.element_id, t.resolved_at,
        EXISTS (SELECT 1 FROM comments k JOIN mentions m ON m.comment_id = k.id WHERE k.thread_id = t.id AND m.user_id = ${user?.id ?? null}) AS mentions_me
      FROM threads t WHERE t.drawing_id = ${drawingId} AND (${only}::uuid IS NULL OR t.id = ${only}::uuid) ORDER BY t.created_at`
    const rows = yield* sql<{ id: string; threadId: string; body: string; createdAt: Date; guestName: string | null; author: Person | null }>`
      SELECT k.id, k.thread_id, k.body, k.created_at, k.guest_name,
        CASE WHEN u.id IS NULL THEN NULL ELSE json_build_object('id', u.id, 'name', u.name, 'color', u.color) END AS author
      FROM comments k JOIN threads t ON t.id = k.thread_id LEFT JOIN users u ON u.id = k.user_id
      WHERE t.drawing_id = ${drawingId} AND (${only}::uuid IS NULL OR t.id = ${only}::uuid) ORDER BY k.created_at`
    const byThread = new Map<string, Array<Comment>>()
    for (const r of rows) {
      const name = r.guestName ?? says("Deleted account")
      const comment: Comment = {
        id: r.id,
        author: r.author ?? { id: "guest", name, color: colorFor(name) },
        guest: r.guestName !== null,
        body: r.body,
        createdAt: r.createdAt
      }
      byThread.set(r.threadId, [...(byThread.get(r.threadId) ?? []), comment])
    }
    return threads.map((t): Thread => ({ ...t, comments: byThread.get(t.id) ?? [] }))
  })

  const write = Effect.fnUntraced(function*(
    drawingId: string,
    threadId: string,
    input: { readonly body: string; readonly mentions: ReadonlyArray<string>; readonly guestName?: string | undefined }
  ) {
    const { user } = yield* CurrentCaller
    const guestName = user === null ? input.guestName?.trim() ?? "" : null
    if (guestName === "") return yield* new Invalid({ message: says("Tell us your name") })
    const id = crypto.randomUUID()
    yield* sql`INSERT INTO comments (id, thread_id, user_id, guest_name, body, search_body)
      VALUES (${id}, ${threadId}, ${user?.id ?? null}, ${guestName}, ${input.body}, ${fold(input.body)})`
    if (user !== null && input.mentions.length > 0) {
      yield* sql`INSERT INTO mentions (comment_id, user_id) SELECT ${id}::uuid, u.id FROM users u
        WHERE ${sql.in("id", input.mentions)} AND u.id IN ${audienceOf(sql, drawingId)}`
    }
  })

  const mine = Effect.fnUntraced(function*(drawingId: string, threadId: string) {
    const rows = yield* sql<{ userId: string | null }>`
      SELECT (SELECT user_id FROM comments k WHERE k.thread_id = t.id ORDER BY created_at LIMIT 1) AS user_id
      FROM threads t WHERE t.id = ${threadId} AND t.drawing_id = ${drawingId}`
    if (rows[0] === undefined) return yield* new NotFound({ message: says("This thread no longer exists") })
    return rows[0].userId
  })

  return handlers.handleAll({
    list: Effect.fn(function*({ params }) {
      yield* access.drawing(params.id, "read")
      return yield* list(params.id)
    }, Effect.catchTag("SqlError", Effect.die)),
    open: Effect.fn(function*({ params, payload }) {
      yield* access.drawing(params.id, "comment")
      const { user } = yield* CurrentCaller
      const count = yield* sql<{ n: number }>`SELECT count(*)::int AS n FROM threads WHERE drawing_id = ${params.id}`
      if ((count[0]?.n ?? 0) >= MAX_THREADS) return yield* new Invalid({ message: says("This drawing has too many open threads") })
      const id = crypto.randomUUID()
      yield* sql.withTransaction(Effect.gen(function*() {
        yield* sql`INSERT INTO threads (id, drawing_id, element_id, x, y) VALUES (${id}, ${params.id}, ${payload.elementId}, ${payload.x}, ${payload.y})`
        yield* write(params.id, id, payload)
      }))
      yield* rooms.notify(params.id, "comments")
      yield* Effect.logDebug("Thread opened", user?.id ?? "guest")
      return (yield* list(params.id, id))[0]!
    }, Effect.catchTag("SqlError", Effect.die)),
    reply: Effect.fn(function*({ params, payload }) {
      yield* access.drawing(params.id, "comment")
      yield* mine(params.id, params.thread)
      const count = yield* sql<{ n: number }>`SELECT count(*)::int AS n FROM comments WHERE thread_id = ${params.thread}`
      if ((count[0]?.n ?? 0) >= MAX_REPLIES) return yield* new Invalid({ message: says("This thread is too long: open another one") })
      yield* sql.withTransaction(Effect.gen(function*() {
        yield* write(params.id, params.thread, payload)
        // An answer reopens the discussion.
        yield* sql`UPDATE threads SET resolved_at = NULL, resolved_by = NULL WHERE id = ${params.thread}`
      }))
      yield* rooms.notify(params.id, "comments")
    }, Effect.catchTag("SqlError", Effect.die)),
    resolve: Effect.fn(function*({ params, payload }) {
      yield* access.drawing(params.id, "comment")
      const { user } = yield* CurrentCaller
      if (user === null) return yield* new Forbidden({ message: says("Sign in to resolve a thread") })
      yield* mine(params.id, params.thread)
      yield* sql`UPDATE threads SET resolved_at = ${payload.resolved ? new Date() : null}, resolved_by = ${payload.resolved ? user.id : null} WHERE id = ${params.thread}`
      yield* rooms.notify(params.id, "comments")
    }, Effect.catchTag("SqlError", Effect.die)),
    remove: Effect.fn(function*({ params }) {
      const at = yield* access.drawing(params.id, "comment")
      const { user } = yield* CurrentCaller
      const author = yield* mine(params.id, params.thread)
      if (user === null || (author !== user.id && !allows(at.access, "manage"))) {
        return yield* new Forbidden({ message: says("Only the person who opened this thread can delete it") })
      }
      yield* sql`DELETE FROM threads WHERE id = ${params.thread}`
      yield* rooms.notify(params.id, "comments")
    }, Effect.catchTag("SqlError", Effect.die))
  })
})).pipe(Layer.provide([DbLayer, Access.layer, Rooms.layer]))
