import { PgClient } from "@effect/sql-pg"
import { Context, Data, Effect, Layer, Redacted, Schema } from "effect"
import * as oauth from "oauth4webapi"
import type { Role } from "../shared/Domain.ts"
import { AppConfig } from "./Config.ts"
import { hmac, same } from "./Crypto.ts"
import { DbLayer } from "./Db.ts"
import { Identity } from "./Identity.ts"
import { Invites } from "./Invites.ts"
import { Settings } from "./Settings.ts"

/** `reason` is a code the sign-in page translates. */
export class LoginRefused extends Data.TaggedError("LoginRefused")<{
  readonly reason: "invitation" | "disabled" | "expired" | "provider" | "email" | "unverified" | "taken"
  readonly cause?: unknown
}> {}

const Pending = Schema.Struct({
  state: Schema.String,
  nonce: Schema.String,
  verifier: Schema.String,
  to: Schema.String,
  invite: Schema.NullOr(Schema.String),
  at: Schema.Finite
})
const PendingJson = Schema.fromJsonString(Pending)
const PENDING_MS = 10 * 60 * 1000

/** Only paths of this site, so that a crafted link cannot send somebody elsewhere after signing in. */
export const localPath = (to: string | null | undefined): string =>
  to != null && /^\/(?![/\\])[^\s\\]*$/.test(to) ? to : "/"

export class Login extends Context.Service<Login, {
  /** Address of the provider and the cookie that ties the answer to this browser. */
  start(to: string, invite: string | null): Effect.Effect<{ readonly url: string; readonly pending: string }, LoginRefused>
  finish(url: URL, pending: string | undefined): Effect.Effect<{ readonly session: string; readonly to: string }, LoginRefused>
}>()("obstilidraw/Login") {
  static readonly layer = Layer.effect(
    Login,
    Effect.gen(function*() {
      const { oidc, publicUrl } = yield* AppConfig
      const sql = yield* PgClient.PgClient
      const identity = yield* Identity
      const invites = yield* Invites
      const settings = yield* Settings
      if (oidc === null) {
        const none = Effect.fail(new LoginRefused({ reason: "provider" }))
        return Login.of({ start: () => none, finish: () => none })
      }

      const client: oauth.Client = { client_id: oidc.clientId }
      const redirectUri = `${publicUrl}/auth/callback`
      const insecure = { [oauth.allowInsecureRequests]: oidc.issuer.startsWith("http://") }
      const http = () => ({ ...insecure, signal: AbortSignal.timeout(15_000) })
      const ask = <A>(f: () => Promise<A>) =>
        Effect.tryPromise({ try: f, catch: (cause) => new LoginRefused({ reason: "provider", cause }) })

      // Cached for an hour, but a failure is forgotten at once: the provider may start after us.
      const [server, forget] = yield* Effect.cachedInvalidateWithTTL(
        ask(async () => {
          const issuer = new URL(oidc.issuer)
          return oauth.processDiscoveryResponse(issuer, await oauth.discoveryRequest(issuer, http()))
        }),
        "1 hour"
      )
      const provider = server.pipe(Effect.tapError(() => forget))

      const seal = (text: string) => `${Buffer.from(text).toString("base64url")}.${hmac(settings.secret, `login:${text}`)}`
      const unseal = (value: string | undefined) => {
        const [body = "", mark = ""] = (value ?? "").split(".")
        const text = Buffer.from(body, "base64url").toString()
        return same(mark, hmac(settings.secret, `login:${text}`)) ? text : null
      }

      const roleFromGroups = (claims: Readonly<Record<string, unknown>>): Role | null => {
        const raw = claims[oidc.groupsClaim]
        const groups = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? [raw] : []
        const has = (name: string) => name !== "" && groups.includes(name)
        return has(oidc.adminGroup) ? "admin" : has(oidc.editorGroup) ? "edit" : has(oidc.readerGroup) ? "read" : null
      }

      const start = Effect.fn("Login.start")(function*(to: string, invite: string | null) {
        const as = yield* provider
        if (as.authorization_endpoint === undefined) return yield* new LoginRefused({ reason: "provider" })
        const pending = {
          state: oauth.generateRandomState(),
          nonce: oauth.generateRandomNonce(),
          verifier: oauth.generateRandomCodeVerifier(),
          to: localPath(to),
          invite,
          at: Date.now()
        }
        const url = new URL(as.authorization_endpoint)
        url.searchParams.set("client_id", oidc.clientId)
        url.searchParams.set("redirect_uri", redirectUri)
        url.searchParams.set("response_type", "code")
        url.searchParams.set("scope", oidc.scopes)
        url.searchParams.set("state", pending.state)
        url.searchParams.set("nonce", pending.nonce)
        url.searchParams.set("code_challenge", yield* Effect.promise(() => oauth.calculatePKCECodeChallenge(pending.verifier)))
        url.searchParams.set("code_challenge_method", "S256")
        return { url: url.href, pending: seal(yield* Schema.encodeEffect(PendingJson)(pending).pipe(Effect.orDie)) }
      })

      const claimsFor = Effect.fnUntraced(function*(url: URL, pending: typeof Pending.Type) {
        const as = yield* provider
        const secret = Redacted.value(oidc.clientSecret)
        const methods = as.token_endpoint_auth_methods_supported
        const auth = methods === undefined || methods.includes("client_secret_basic")
          ? oauth.ClientSecretBasic(secret)
          : oauth.ClientSecretPost(secret)
        return yield* ask(async () => {
          const params = oauth.validateAuthResponse(as, client, url, pending.state)
          const answer = await oauth.authorizationCodeGrantRequest(as, client, auth, params, redirectUri, pending.verifier, http())
          const tokens = await oauth.processAuthorizationCodeResponse(as, client, answer, {
            expectedNonce: pending.nonce,
            requireIdToken: true
          })
          const id = oauth.getValidatedIdTokenClaims(tokens)
          if (id === undefined) throw new Error("The provider sent no id token")
          // Some providers only put the subject in the token and the rest behind the user info endpoint.
          if (as.userinfo_endpoint === undefined || (id["email"] !== undefined && id["name"] !== undefined)) return { ...id }
          const info = await oauth.processUserInfoResponse(
            as, client, id.sub, await oauth.userInfoRequest(as, client, tokens.access_token, http())
          )
          return { ...info, ...id }
        })
      })

      const isVerified = (claims: Readonly<Record<string, unknown>>) => oidc.trustEmail || claims["email_verified"] === true

      const admit = Effect.fnUntraced(function*(claims: { readonly sub: string } & Readonly<Record<string, unknown>>, invite: string | null) {
        const text = (key: string) => typeof claims[key] === "string" && claims[key].trim() !== "" ? claims[key].trim() : null
        const email = text("email")?.toLowerCase() ?? null
        if (email === null) return yield* new LoginRefused({ reason: "email" })
        const verified = isVerified(claims)
        const name = (text("name") ?? text("preferred_username") ?? email.split("@")[0]!).slice(0, 100)
        const mapped = roleFromGroups(claims)

        // Two people signing in at the same moment on a new instance must not both be the first.
        yield* sql`LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE`
        const found = yield* sql<{ id: string; subject: string | null; disabled: boolean; role: Role; roleFromGroup: boolean; hasPassword: boolean; otherAdmins: number }>`
          SELECT id, subject, disabled, role, role_from_group, password_hash IS NOT NULL AS has_password,
            (SELECT count(*)::int FROM users o WHERE o.role = 'admin' AND NOT o.disabled AND o.id <> users.id) AS other_admins
          FROM users WHERE subject = ${claims.sub} OR lower(email) = ${email}
          ORDER BY (subject = ${claims.sub}) DESC NULLS LAST LIMIT 1`
        const known = found[0]
        if (known !== undefined) {
          if (known.disabled) return yield* new LoginRefused({ reason: "disabled" })
          // Same address, other subject: trusted only when the provider vouches for the address.
          if (known.subject !== claims.sub && !verified) return yield* new LoginRefused({ reason: "taken" })
          // Somebody else may have held this account until now, and nobody checked the address of an
          // account with a password: what they opened with it closes, and only the provider opens it again.
          if (known.subject !== claims.sub && (known.subject !== null || known.hasPassword)) {
            yield* sql`UPDATE users SET password_hash = NULL, reset_hash = NULL WHERE id = ${known.id}`
            yield* sql`DELETE FROM sessions WHERE user_id = ${known.id}`
            yield* sql`DELETE FROM api_keys WHERE user_id = ${known.id}`
          }
          // A role given by a group goes away with it, but an instance never loses its last admin.
          const left = mapped === null && known.roleFromGroup && claims[oidc.groupsClaim] !== undefined
          const wanted: Role = mapped ?? (left ? (oidc.open ? oidc.defaultRole : "read") : known.role)
          const role = known.role === "admin" && known.otherAdmins === 0 ? "admin" : wanted
          const other = yield* sql`SELECT 1 FROM users WHERE lower(email) = ${email} AND id <> ${known.id}`
          yield* sql`UPDATE users SET subject = ${claims.sub}, name = ${name}, role = ${role}, role_from_group = ${mapped !== null || role !== wanted || (known.roleFromGroup && !left)},
            email = ${other.length > 0 || !verified ? sql`email` : email}, last_seen_at = now() WHERE id = ${known.id}`
          return known.id
        }
        // Drawings are shared by address: an account on an address nobody checked could receive those of somebody else.
        if (!verified) return yield* new LoginRefused({ reason: "unverified" })
        const count = yield* sql<{ n: number }>`SELECT count(*)::int AS n FROM users`
        const role: Role | null = count[0]?.n === 0
          ? "admin"
          : mapped ?? (yield* invites.promised(invite, verified ? email : null)) ?? (oidc.open ? oidc.defaultRole : null)
        if (role === null) return yield* new LoginRefused({ reason: "invitation" })
        const { id } = yield* identity.createUser({ subject: claims.sub, email, name, role })
        if (mapped !== null) yield* sql`UPDATE users SET role_from_group = true WHERE id = ${id}`
        return id
      })

      const finish = Effect.fn("Login.finish")(function*(url: URL, cookie: string | undefined) {
        const text = unseal(cookie)
        if (text === null) return yield* new LoginRefused({ reason: "expired" })
        const pending = yield* Schema.decodeEffect(PendingJson)(text).pipe(
          Effect.mapError((cause) => new LoginRefused({ reason: "expired", cause }))
        )
        if (Date.now() - pending.at > PENDING_MS) return yield* new LoginRefused({ reason: "expired" })
        const claims = yield* claimsFor(url, pending)
        const userId = yield* sql.withTransaction(admit(claims, pending.invite))
        const { drawingId } = yield* invites.accept(
          userId, pending.invite, isVerified(claims) && typeof claims["email"] === "string" ? claims["email"] : null
        )
        return { session: yield* identity.openSession(userId), to: drawingId === null ? pending.to : `/d/${drawingId}` }
      }, Effect.catchTag("SqlError", Effect.die))

      return Login.of({ start, finish })
    })
  ).pipe(Layer.provide([DbLayer, Identity.layer, Invites.layer, Settings.layer]))
}
