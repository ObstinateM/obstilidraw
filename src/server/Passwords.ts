import { PgClient } from "@effect/sql-pg"
import { Clock, Context, Effect, Layer, Semaphore } from "effect"
import { Invalid, NotFound } from "../shared/Api.ts"
import { says } from "../shared/messages.ts"
import { AppConfig } from "./Config.ts"
import { attempts, checkPassword, hashPassword, sha256, token } from "./Crypto.ts"
import { DbLayer } from "./Db.ts"
import { Identity } from "./Identity.ts"
import { Invites } from "./Invites.ts"

interface Opened {
  readonly session: string
  readonly to: string
}
export interface ResetLink {
  readonly url: string
  readonly expiresAt: Date
}

const OFF = new Invalid({ message: says("Accounts with a password are turned off on this instance") })
const WRONG = new Invalid({ message: says("The address or the password does not match") })

/** Accounts kept by Obstilidraw itself, for instances without an identity provider. */
export class Passwords extends Context.Service<Passwords, {
  /** True until somebody has created the first account. */
  readonly empty: Effect.Effect<boolean>
  /** The first account of the instance. It is an admin. */
  setup(input: { readonly name: string; readonly email: string; readonly password: string }): Effect.Effect<Opened, Invalid>
  /** Creates the account an invitation promised. */
  join(input: { readonly invite: string; readonly name: string; readonly password: string }): Effect.Effect<Opened, Invalid | NotFound>
  signIn(input: { readonly email: string; readonly password: string; readonly invite: string | null }): Effect.Effect<Opened, Invalid>
  change(userId: string, input: { readonly current: string; readonly password: string }): Effect.Effect<Opened, Invalid>
  /** A link to choose a new password, since Obstilidraw sends no e-mail. */
  resetLink(who: { readonly id: string } | { readonly email: string }): Effect.Effect<ResetLink, Invalid | NotFound>
  reset(input: { readonly token: string; readonly password: string }): Effect.Effect<Opened, Invalid | NotFound>
}>()("obstilidraw/Passwords") {
  static readonly layer = Layer.effect(
    Passwords,
    Effect.gen(function*() {
      const sql = yield* PgClient.PgClient
      const { oidc, passwords, publicUrl } = yield* AppConfig
      const identity = yield* Identity
      const invites = yield* Invites
      const tries = attempts(20)
      // Each check takes 32 MB and a good part of a processor: a crowd at the door must wait in line.
      const line = yield* Semaphore.make(2)
      const hash = (password: string) => line.withPermit(hashPassword(password))
      const check = (password: string, stored: string) => line.withPermit(checkPassword(password, stored))
      const enabled = passwords ? Effect.void : Effect.fail(OFF)
      // Checked when the address is unknown, so that the answer takes as long as for a real account.
      const nobody = yield* hashPassword(token())

      const count = sql<{ n: number }>`SELECT count(*)::int AS n FROM users`.pipe(Effect.map((rows) => rows[0]?.n ?? 0))
      const lock = sql`LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE`

      const attempt = Effect.fnUntraced(function*(key: string) {
        if (!tries.take(key, yield* Clock.currentTimeMillis)) {
          return yield* new Invalid({ message: says("Too many attempts. Wait five minutes.") })
        }
      })

      const setup = Effect.fn("Passwords.setup")(function*(input: { readonly name: string; readonly email: string; readonly password: string }) {
        yield* enabled
        if ((yield* count) > 0) return yield* new Invalid({ message: says("The first account already exists. Sign in.") })
        const passwordHash = yield* hash(input.password)
        const id = yield* sql.withTransaction(Effect.gen(function*() {
          yield* lock
          // Two people opening a new instance at the same moment must not both be the first.
          if ((yield* count) > 0) return yield* new Invalid({ message: says("The first account already exists. Sign in.") })
          const user = yield* identity.createUser({ subject: null, email: input.email.toLowerCase(), name: input.name, role: "admin" })
          yield* sql`UPDATE users SET password_hash = ${passwordHash} WHERE id = ${user.id}`
          return user.id
        }))
        return { session: yield* identity.openSession(id), to: "/" }
      }, Effect.catchTag("SqlError", Effect.die))

      const join = Effect.fn("Passwords.join")(function*(input: { readonly invite: string; readonly name: string; readonly password: string }) {
        yield* enabled
        yield* invites.show(input.invite)
        const passwordHash = yield* hash(input.password)
        const { drawingId, id } = yield* sql.withTransaction(Effect.gen(function*() {
          yield* lock
          const { email, role } = yield* invites.show(input.invite)
          const known = yield* sql`SELECT 1 FROM users WHERE lower(email) = ${email}`
          if (known.length > 0) return yield* new Invalid({ message: says("An account already exists with this address. Sign in.") })
          const user = yield* identity.createUser({ subject: null, email, name: input.name, role })
          yield* sql`UPDATE users SET password_hash = ${passwordHash} WHERE id = ${user.id}`
          // Only what this link promised: nobody checked that the address belongs to this person.
          const { drawingId } = yield* invites.accept(user.id, input.invite, null)
          return { id: user.id, drawingId }
        }))
        return { session: yield* identity.openSession(id), to: drawingId === null ? "/" : `/d/${drawingId}` }
      }, Effect.catchTag("SqlError", Effect.die))

      const signIn = Effect.fn("Passwords.signIn")(function*(
        input: { readonly email: string; readonly password: string; readonly invite: string | null }
      ) {
        yield* enabled
        const email = input.email.toLowerCase()
        yield* attempt(email)
        const rows = yield* sql<{ id: string; passwordHash: string | null; disabled: boolean }>`
          SELECT id, password_hash, disabled FROM users WHERE lower(email) = ${email}`
        const user = rows[0]
        const right = yield* check(input.password, user?.passwordHash ?? nobody)
        if (user === undefined || user.passwordHash === null || !right) return yield* WRONG
        tries.forget(email)
        if (user.disabled) return yield* new Invalid({ message: says("Your account is disabled. An admin can enable it again.") })
        const { drawingId } = input.invite === null ? { drawingId: null } : yield* invites.accept(user.id, input.invite, null)
        return { session: yield* identity.openSession(user.id), to: drawingId === null ? "/" : `/d/${drawingId}` }
      }, Effect.catchTag("SqlError", Effect.die))

      /** Whoever was signed in with the old password no longer is. */
      const replace = Effect.fnUntraced(function*(userId: string, passwordHash: string) {
        yield* sql`UPDATE users SET password_hash = ${passwordHash}, reset_hash = NULL, reset_expires_at = NULL WHERE id = ${userId}`
        yield* sql`DELETE FROM sessions WHERE user_id = ${userId}`
      })

      const change = Effect.fn("Passwords.change")(function*(userId: string, input: { readonly current: string; readonly password: string }) {
        yield* enabled
        yield* attempt(userId)
        const rows = yield* sql<{ passwordHash: string | null }>`SELECT password_hash FROM users WHERE id = ${userId}`
        const stored = rows[0]?.passwordHash ?? null
        if (stored === null) return yield* new Invalid({ message: says("Your account has no password here") })
        if (!(yield* check(input.current, stored))) return yield* new Invalid({ message: says("This is not your current password") })
        tries.forget(userId)
        yield* sql.withTransaction(replace(userId, yield* hash(input.password)))
        return { session: yield* identity.openSession(userId), to: "/" }
      }, Effect.catchTag("SqlError", Effect.die))

      const resetLink = Effect.fn("Passwords.resetLink")(function*(who: { readonly id: string } | { readonly email: string }) {
        yield* enabled
        const rows = yield* sql<{ id: string; subject: string | null }>`SELECT id, subject FROM users
          WHERE ${"id" in who ? sql`id = ${who.id}` : sql`lower(email) = ${who.email.toLowerCase()}`}`
        const user = rows[0]
        if (user === undefined) return yield* new NotFound({ message: says("This account does not exist") })
        if (user.subject !== null && oidc !== null) {
          return yield* new Invalid({ message: says("This person signs in with SSO: their password is changed there") })
        }
        const value = token(24)
        const made = yield* sql<{ resetExpiresAt: Date }>`UPDATE users
          SET reset_hash = ${sha256(value)}, reset_expires_at = now() + interval '1 day' WHERE id = ${user.id} RETURNING reset_expires_at`
        return { url: `${publicUrl}/password/${value}`, expiresAt: made[0]!.resetExpiresAt }
      }, Effect.catchTag("SqlError", Effect.die))

      const reset = Effect.fn("Passwords.reset")(function*(input: { readonly token: string; readonly password: string }) {
        yield* enabled
        const gone = new NotFound({ message: says("This link has expired or was already used. Ask an admin for another one.") })
        const owner = sql<{ id: string }>`SELECT id FROM users
          WHERE reset_hash = ${sha256(input.token)} AND reset_expires_at > now() AND NOT disabled FOR UPDATE`
        if ((yield* owner).length === 0) return yield* gone
        const passwordHash = yield* hash(input.password)
        const id = yield* sql.withTransaction(Effect.gen(function*() {
          const rows = yield* owner
          if (rows[0] === undefined) return yield* gone
          yield* replace(rows[0].id, passwordHash)
          return rows[0].id
        }))
        return { session: yield* identity.openSession(id), to: "/" }
      }, Effect.catchTag("SqlError", Effect.die))

      return Passwords.of({
        empty: passwords ? count.pipe(Effect.map((n) => n === 0), Effect.orDie) : Effect.succeed(false),
        setup,
        join,
        signIn,
        change,
        resetLink,
        reset
      })
    })
  ).pipe(Layer.provide([DbLayer, Identity.layer, Invites.layer]))
}
