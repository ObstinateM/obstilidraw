import { PgClient } from "@effect/sql-pg"
import { Clock, Context, Effect, Layer } from "effect"
import { HttpServerRequest } from "effect/http"
import { type Caller, CurrentCaller, Forbidden, Identify, Unauthorized } from "../shared/Api.ts"
import { colorFor } from "../shared/elements.ts"
import type { Role, User } from "../shared/Domain.ts"
import { says } from "../shared/messages.ts"
import { hmac, same, sha256, token } from "./Crypto.ts"
import { DbLayer } from "./Db.ts"
import { Settings } from "./Settings.ts"

export const SESSION_COOKIE = "obstilidraw_session"
export const linkCookie = (linkId: string): string => `obstilidraw_link_${linkId.slice(0, 8)}`
export const SESSION_DAYS = 30

interface UserRow {
  readonly id: string
  readonly name: string
  readonly email: string
  readonly role: Role
  readonly color: string
  readonly disabled: boolean
  readonly lastSeenAt: Date | null
}
export const toUser = (r: UserRow): User => ({
  id: r.id, name: r.name, email: r.email, role: r.role, color: r.color, disabled: r.disabled, lastSeenAt: r.lastSeenAt
})

export class Identity extends Context.Service<Identity, {
  /** Reads who is calling from the cookies, the bearer key and the share link of a request. */
  identify(request: HttpServerRequest.HttpServerRequest): Effect.Effect<Caller, Unauthorized>
  openSession(userId: string): Effect.Effect<string>
  closeSession(token: string): Effect.Effect<void>
  /** Cookie value proving that the password of a link was given. */
  unlockValue(linkId: string, passwordHash: string): string
  createUser(input: { readonly subject: string | null; readonly email: string; readonly name: string; readonly role: Role }): Effect.Effect<User>
}>()("obstilidraw/Identity") {
  static readonly layer = Layer.effect(
    Identity,
    Effect.gen(function*() {
      const sql = yield* PgClient.PgClient
      const settings = yield* Settings
      const seen = new Map<string, number>()

      const unlockValue = (linkId: string, passwordHash: string) => hmac(settings.secret, `link:${linkId}:${passwordHash}`)

      const touch = Effect.fnUntraced(function*(userId: string) {
        const now = yield* Clock.currentTimeMillis
        if (now - (seen.get(userId) ?? 0) < 60_000) return
        seen.set(userId, now)
        yield* sql`UPDATE users SET last_seen_at = now() WHERE id = ${userId}`
      })

      const identify = Effect.fn("Identity.identify")(function*(request: HttpServerRequest.HttpServerRequest) {
        const query = new URL(request.url, "http://local").searchParams
        const linkToken = request.headers["x-obstilidraw-link"] ?? query.get("link")
        const link: Caller["link"] = linkToken
          ? {
            token: linkToken,
            unlocked: (id, passwordHash) => same(request.cookies[linkCookie(id)] ?? "", unlockValue(id, passwordHash))
          }
          : null

        const bearer = /^Bearer (obd_[\w-]+)$/.exec(request.headers["authorization"] ?? "")?.[1]
        if (request.headers["authorization"] !== undefined && bearer === undefined) {
          return yield* new Unauthorized({ message: says("This API key cannot be read") })
        }
        if (bearer !== undefined) {
          const rows = yield* sql<UserRow & { keyId: string; write: boolean; collectionId: string | null }>`
            SELECT u.*, k.id AS key_id, k.write, k.collection_id FROM api_keys k JOIN users u ON u.id = k.user_id
            WHERE k.key_hash = ${sha256(bearer)} AND NOT u.disabled`
          const row = rows[0]
          if (row === undefined) return yield* new Unauthorized({ message: says("This API key is unknown or revoked") })
          yield* sql`UPDATE api_keys SET last_used_at = now() WHERE id = ${row.keyId}`
          return { user: toUser(row), key: { write: row.write, collectionId: row.collectionId }, link: null }
        }

        const session = request.cookies[SESSION_COOKIE]
        if (session === undefined) return { user: null, key: null, link }
        const rows = yield* sql<UserRow>`
          SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ${sha256(session)} AND s.expires_at > now() AND NOT u.disabled`
        if (rows[0] === undefined) return { user: null, key: null, link }
        yield* touch(rows[0].id)
        return { user: toUser(rows[0]), key: null, link }
      }, Effect.catchTag("SqlError", Effect.die))

      const openSession = Effect.fn("Identity.openSession")(function*(userId: string) {
        const value = token()
        yield* sql`DELETE FROM sessions WHERE expires_at < now()`
        yield* sql`INSERT INTO sessions (token_hash, user_id, expires_at)
          VALUES (${sha256(value)}, ${userId}, now() + ${`${SESSION_DAYS} days`}::interval)`
        return value
      }, Effect.orDie)

      const createUser = Effect.fn("Identity.createUser")(function*(
        input: { readonly subject: string | null; readonly email: string; readonly name: string; readonly role: Role }
      ) {
        const id = crypto.randomUUID()
        const rows = yield* sql<UserRow>`
          INSERT INTO users (id, subject, email, name, color, role)
          VALUES (${id}, ${input.subject}, ${input.email}, ${input.name}, ${colorFor(id)}, ${input.role}) RETURNING *`
        yield* sql`INSERT INTO workspaces (id, personal_of) VALUES (${id}, ${id})`
        yield* sql`INSERT INTO workspace_members (workspace_id, user_id, access) VALUES (${id}, ${id}, 'manage')`
        yield* sql`INSERT INTO collections (id, name, personal_of, workspace_id, created_by)
          VALUES (${crypto.randomUUID()}, ${says("Drafts")}, ${id}, ${id}, ${id})`
        return toUser(rows[0]!)
      }, sql.withTransaction, Effect.orDie)

      return Identity.of({
        identify,
        openSession,
        closeSession: (value) => sql`DELETE FROM sessions WHERE token_hash = ${sha256(value)}`.pipe(Effect.asVoid, Effect.orDie),
        unlockValue,
        createUser
      })
    })
  ).pipe(Layer.provide([DbLayer, Settings.layer]))
}

export const IdentifyLayer = Layer.effect(
  Identify,
  Effect.gen(function*() {
    const identity = yield* Identity
    return Identify.of((httpEffect) =>
      Effect.gen(function*() {
        const request = yield* HttpServerRequest.HttpServerRequest
        const caller = yield* identity.identify(request)
        return yield* Effect.provideService(httpEffect, CurrentCaller, caller)
      })
    )
  })
).pipe(Layer.provide(Identity.layer))

/** The signed-in user behind the call. Keys limited to reading are refused when `write` is asked. */
export const requireUser = Effect.fnUntraced(function*(need: "read" | "write" = "read") {
  const caller = yield* CurrentCaller
  if (caller.user === null) return yield* new Unauthorized({ message: says("Sign in to continue") })
  if (need === "write" && caller.key !== null && !caller.key.write) {
    return yield* new Forbidden({ message: says("This key can only read") })
  }
  return caller.user
})

/** Who gets in is decided by people in person: a leaked key must not open the door to others. */
export const requireInPerson = Effect.gen(function*() {
  const user = yield* requireUser()
  if ((yield* CurrentCaller).key !== null) return yield* new Forbidden({ message: says("A key cannot manage people") })
  return user
})

/** An admin, in person: a key never manages the instance. */
export const requireAdmin = Effect.gen(function*() {
  const caller = yield* CurrentCaller
  if (caller.user === null) return yield* new Unauthorized({ message: says("Sign in to continue") })
  if (caller.user.role !== "admin" || caller.key !== null) return yield* new Forbidden({ message: says("Only for admins") })
  return caller.user
})
