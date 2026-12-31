import { PgClient } from "@effect/sql-pg"
import { Clock, Effect, Layer, Option, Schedule, Schema, Semaphore } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { Socket } from "effect/socket"
import { CurrentCaller, Forbidden, Invalid, NotFound, type Unauthorized } from "../shared/Api.ts"
import { allows, type Element } from "../shared/Domain.ts"
import { alive, boxOf, colorFor } from "../shared/elements.ts"
import { ClientMessageJson, type ServerMessage, ServerMessageJson } from "../shared/Protocol.ts"
import { says } from "../shared/messages.ts"
import { Access } from "./Access.ts"
import { AppConfig } from "./Config.ts"
import { attempts, checkPassword } from "./Crypto.ts"
import { DbLayer } from "./Db.ts"
import { Drawings } from "./Drawings.ts"
import { Identity, linkCookie, SESSION_COOKIE, SESSION_DAYS } from "./Identity.ts"
import { localPath, Login } from "./Login.ts"
import { Passwords } from "./Passwords.ts"
import { Render } from "./Render.ts"
import { Rooms } from "./Rooms.ts"

type Failure = NotFound | Forbidden | Unauthorized | Invalid
const STATUS: Record<Failure["_tag"], number> = { NotFound: 404, Forbidden: 403, Unauthorized: 401, Invalid: 422 }

/** Same answers as the typed API for the routes that carry bytes instead of JSON. */
export const asCaller = Effect.gen(function*() {
  const identity = yield* Identity
  return <R>(effect: Effect.Effect<HttpServerResponse.HttpServerResponse, Failure, R>) =>
    Effect.gen(function*() {
      const caller = yield* identity.identify(yield* HttpServerRequest.HttpServerRequest)
      return yield* Effect.provideService(effect, CurrentCaller, caller)
    }).pipe(
      Effect.catch((e) => Effect.succeed(HttpServerResponse.jsonUnsafe({ _tag: e._tag, message: e.message }, { status: STATUS[e._tag] })))
    )
})

const param = (name: string) =>
  Effect.map(HttpRouter.params, (all) => all[name] ?? "")

const drawingId = Effect.gen(function*() {
  const id = yield* param("id")
  if (!/^[0-9a-f-]{36}$/i.test(id)) return yield* new NotFound({ message: says("This drawing does not exist") })
  return id
})
const query = Effect.map(HttpServerRequest.HttpServerRequest, (r) => new URL(r.url, "http://local").searchParams)

/** Images come from users: whatever they contain, a browser must never run it as a page of this site. */
const inert = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  "cross-origin-resource-policy": "same-origin"
}

const fileName = (title: string, extension: string) =>
  `attachment; filename="obstilidraw.${extension}"; filename*=UTF-8''${encodeURIComponent(`${title}.${extension}`).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`

const FileRoutes = HttpRouter.addAll(Effect.gen(function*() {
  const drawings = yield* Drawings
  const access = yield* Access
  const rooms = yield* Rooms
  const render = yield* Render
  const guarded = yield* asCaller
  const turns = yield* Semaphore.make(2)
  const pictures = new Map<string, Uint8Array>()

  /** Small pictures are asked for again and again, and never change for a given revision. */
  const remember = <E, R>(key: string, make: Effect.Effect<Uint8Array, E, R>) =>
    Effect.gen(function*() {
      const known = pictures.get(key)
      if (known !== undefined) {
        pictures.delete(key)
        pictures.set(key, known)
        return known
      }
      const made = yield* turns.withPermit(make)
      pictures.set(key, made)
      if (pictures.size > 400) pictures.delete(pictures.keys().next().value!)
      return made
    })

  const png = (data: Uint8Array, fixed: boolean) =>
    HttpServerResponse.uint8Array(data, {
      contentType: "image/png",
      headers: { ...inert, "cache-control": fixed ? "private, max-age=2592000, immutable" : "private, no-cache" }
    })

  const scene = Effect.fnUntraced(function*(id: string, only?: ReadonlySet<string>) {
    const now = yield* rooms.current(id)
    const elements = alive(now.elements).filter((e) => only === undefined || only.has(e.id))
    const background = now.appState["viewBackgroundColor"]
    return {
      rev: now.rev,
      appState: now.appState,
      elements,
      files: yield* drawings.filesFor(id, elements),
      background: typeof background === "string" ? background : "#ffffff"
    }
  })

  return [
    HttpRouter.route("PUT", "/api/v1/drawings/:id/files/:file", guarded(Effect.gen(function*() {
      const request = yield* HttpServerRequest.HttpServerRequest
      const id = yield* drawingId
      yield* access.drawing(id, "edit")
      const body = yield* request.arrayBuffer.pipe(Effect.mapError(() => new Invalid({ message: says("This image cannot be read or is too large: 20 MB at most") })))
      yield* drawings.putFile(id, yield* param("file"), {
        mime: (request.headers["content-type"] ?? "").split(";")[0]!.trim(),
        data: new Uint8Array(body)
      })
      return HttpServerResponse.empty()
    }))),
    HttpRouter.route("GET", "/api/v1/drawings/:id/files/:file", guarded(Effect.gen(function*() {
      const file = yield* drawings.file(yield* drawingId, yield* param("file"))
      return HttpServerResponse.uint8Array(file.data, {
        contentType: file.mime,
        headers: { ...inert, "cache-control": "private, max-age=31536000, immutable" }
      })
    }))),
    HttpRouter.route("GET", "/api/v1/drawings/:id/thumbnail.png", guarded(Effect.gen(function*() {
      const id = yield* drawingId
      const q = yield* query
      yield* access.drawing(id, "read")
      const dark = q.get("dark") === "1"
      const { rev } = yield* rooms.current(id)
      const data = yield* remember(`${id}:${rev}:${dark}`, Effect.gen(function*() {
        const s = yield* scene(id)
        return yield* render.png({ ...s, width: 640, maxHeight: 960, padding: 32, dark })
      }))
      return png(data, q.get("rev") === String(rev))
    }))),
    HttpRouter.route("GET", "/api/v1/drawings/:id/crop.png", guarded(Effect.gen(function*() {
      const id = yield* drawingId
      const q = yield* query
      yield* access.drawing(id, "read")
      const target = q.get("element") ?? ""
      const dark = q.get("dark") === "1"
      const { rev } = yield* rooms.current(id)
      const data = yield* remember(`${id}:${rev}:${dark}:${target}`, Effect.gen(function*() {
        const s = yield* scene(id)
        const element = s.elements.find((e) => e.id === target)
        if (element === undefined) return yield* new NotFound({ message: says("This element no longer exists") })
        const b = boxOf(element)
        const width = Math.max(b.width + 160, 420)
        const height = width * 0.5
        const box = { x: b.x + b.width / 2 - width / 2, y: b.y + b.height / 2 - height / 2, width, height }
        return yield* render.png({ ...s, box, highlight: [target], width: 640, dark })
      }))
      return png(data, q.get("rev") === String(rev))
    }))),
    ...(["png", "svg", "excalidraw"] as const).map((format) =>
      HttpRouter.route("GET", `/api/v1/drawings/:id/export.${format}`, guarded(Effect.gen(function*() {
        const id = yield* drawingId
        const q = yield* query
        const { title } = yield* drawings.summary(id)
        const s = yield* scene(id)
        const frame = q.get("frame") ?? undefined
        const input = { ...s, ...(frame === undefined ? {} : { frame }), dark: q.get("dark") === "1" }
        const headers = { ...inert, "content-disposition": fileName(title, format), "cache-control": "private, no-cache" }
        if (format === "png") {
          const width = Math.min(4096, Math.max(16, Number(q.get("width")) || 2048))
          const data = yield* turns.withPermit(render.png({ ...input, width }))
          return HttpServerResponse.uint8Array(data, { contentType: "image/png", headers })
        }
        if (format === "svg") {
          return HttpServerResponse.text(yield* turns.withPermit(render.svg(input)), { contentType: "image/svg+xml", headers })
        }
        return HttpServerResponse.text(sceneFile(s.elements, s.appState, s.files), {
          contentType: "application/vnd.excalidraw+json",
          headers
        })
      })))
    )
  ]
})).pipe(Layer.provide([Drawings.layer, Access.layer, Rooms.layer, Render.layer, Identity.layer]))

/** What Excalidraw writes in a .excalidraw file. */
export const sceneFile = (
  elements: ReadonlyArray<Element>,
  appState: Readonly<Record<string, unknown>>,
  files: ReadonlyMap<string, { readonly mime: string; readonly data: Uint8Array }>
): string =>
  JSON.stringify({
    type: "excalidraw",
    version: 2,
    source: "obstilidraw",
    elements,
    appState,
    files: Object.fromEntries(Array.from(files, ([id, f]) => [id, {
      id,
      mimeType: f.mime,
      dataURL: `data:${f.mime};base64,${Buffer.from(f.data).toString("base64")}`,
      created: 1
    }]))
  })

const LOGIN_COOKIE = "obstilidraw_login"

const Typed = Schema.String.check(Schema.isMaxLength(200))
const NewPassword = Schema.String.check(Schema.isMinLength(10), Schema.isMaxLength(200))
const PersonName = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(100))
const Email = Schema.Trim.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/), Schema.isMaxLength(200))

const LoginRoutes = HttpRouter.addAll(Effect.gen(function*() {
  const login = yield* Login
  const identity = yield* Identity
  const sql = yield* PgClient.PgClient
  const passwords = yield* Passwords
  const { oidc, publicUrl } = yield* AppConfig
  const secure = publicUrl.startsWith("https://")
  const cookie = { httpOnly: true, secure, sameSite: "lax" as const, path: "/" }
  const tries = attempts(20)
  const refused = (reason: string) =>
    HttpServerResponse.redirect(`/sign-in?refused=${reason}`).pipe(HttpServerResponse.expireCookieUnsafe(LOGIN_COOKIE, { path: "/" }))

  /** A form about passwords: it answers with the page to go to, and a session. */
  const form = <S extends Schema.Top & { readonly DecodingServices: never }, R>(
    path: `/auth/${string}`,
    schema: S,
    open: (input: S["Type"]) => Effect.Effect<{ readonly session: string; readonly to: string }, Failure, R>
  ) =>
    HttpRouter.route("POST", path, Effect.gen(function*() {
      const input = yield* HttpServerRequest.schemaBodyJson(schema).pipe(
        Effect.mapError(() => new Invalid({ message: says("Check the fields: a valid e-mail address, and a password of at least 10 characters") }))
      )
      const { session, to } = yield* open(input)
      return HttpServerResponse.jsonUnsafe({ to }).pipe(
        HttpServerResponse.setCookieUnsafe(SESSION_COOKIE, session, { ...cookie, maxAge: `${SESSION_DAYS} days` })
      )
    }).pipe(
      Effect.catch((e) => Effect.succeed(HttpServerResponse.jsonUnsafe({ _tag: e._tag, message: e.message }, { status: STATUS[e._tag] })))
    ))

  return [
    form("/auth/setup", Schema.Struct({ name: PersonName, email: Email, password: NewPassword }), passwords.setup),
    form("/auth/join", Schema.Struct({ invite: Schema.String, name: PersonName, password: NewPassword }), passwords.join),
    form("/auth/password", Schema.Struct({ email: Email, password: Typed, invite: Schema.NullOr(Schema.String) }), passwords.signIn),
    form("/auth/reset", Schema.Struct({ token: Schema.String, password: NewPassword }), passwords.reset),
    form("/auth/change", Schema.Struct({ current: Typed, password: NewPassword }), Effect.fnUntraced(function*(input) {
      const caller = yield* identity.identify(yield* HttpServerRequest.HttpServerRequest)
      if (caller.user === null || caller.key !== null) return yield* new Forbidden({ message: says("Sign in to continue") })
      return yield* passwords.change(caller.user.id, input)
    })),
    HttpRouter.route("GET", "/auth/login", Effect.gen(function*() {
      const q = yield* query
      if (oidc === null) {
        const invite = q.get("invite")
        return HttpServerResponse.redirect(
          invite === null ? `/sign-in?to=${encodeURIComponent(localPath(q.get("to")))}` : `/invitation/${encodeURIComponent(invite)}`
        )
      }
      const { pending, url } = yield* login.start(localPath(q.get("to")), q.get("invite"))
      return HttpServerResponse.redirect(url).pipe(
        HttpServerResponse.setCookieUnsafe(LOGIN_COOKIE, pending, { ...cookie, maxAge: "10 minutes" })
      )
    }).pipe(
      Effect.catchTag("LoginRefused", (e) => Effect.as(Effect.logError("The identity provider did not answer", e.cause), refused(e.reason)))
    )),
    HttpRouter.route("GET", "/auth/callback", Effect.gen(function*() {
      const request = yield* HttpServerRequest.HttpServerRequest
      const { session, to } = yield* login.finish(new URL(request.url, publicUrl), request.cookies[LOGIN_COOKIE])
      return HttpServerResponse.redirect(to).pipe(
        HttpServerResponse.setCookieUnsafe(SESSION_COOKIE, session, { ...cookie, maxAge: `${SESSION_DAYS} days` }),
        HttpServerResponse.expireCookieUnsafe(LOGIN_COOKIE, { path: "/" })
      )
    }).pipe(
      Effect.catchTag("LoginRefused", (e) => Effect.as(Effect.logWarning("Sign in refused", e.reason, e.cause), refused(e.reason)))
    )),
    HttpRouter.route("POST", "/auth/logout", Effect.gen(function*() {
      const request = yield* HttpServerRequest.HttpServerRequest
      const session = request.cookies[SESSION_COOKIE]
      if (session !== undefined) yield* identity.closeSession(session)
      return HttpServerResponse.empty().pipe(HttpServerResponse.expireCookieUnsafe(SESSION_COOKIE, { path: "/" }))
    })),
    HttpRouter.route("POST", "/auth/links/:token", Effect.gen(function*() {
      const token = yield* param("token")
      const answer = (status: number, message: string) => HttpServerResponse.jsonUnsafe({ message }, { status })
      const { password } = yield* HttpServerRequest.schemaBodyJson(Schema.Struct({ password: Schema.String.check(Schema.isMaxLength(200)) }))
      const now = yield* Clock.currentTimeMillis
      const rows = yield* sql<{ id: string; passwordHash: string | null }>`
        SELECT id, password_hash FROM share_links WHERE token = ${token} AND (expires_at IS NULL OR expires_at > now())`.pipe(Effect.orDie)
      const link = rows[0]
      if (link === undefined || link.passwordHash === null) return answer(404, says("This link has expired or was revoked"))
      if (!tries.take(token, now)) return answer(429, says("Too many attempts. Wait five minutes."))
      if (!(yield* checkPassword(password, link.passwordHash))) return answer(422, says("This is not the right password"))
      tries.forget(token)
      return HttpServerResponse.empty().pipe(
        HttpServerResponse.setCookieUnsafe(linkCookie(link.id), identity.unlockValue(link.id, link.passwordHash), { ...cookie, maxAge: "7 days" })
      )
    }).pipe(
      Effect.catch(() => Effect.succeed(HttpServerResponse.jsonUnsafe({ message: says("This password cannot be read") }, { status: 422 })))
    ))
  ]
})).pipe(Layer.provide([Login.layer, Passwords.layer, Identity.layer, DbLayer]))

const encodeMessage = Schema.encodeEffect(ServerMessageJson)
const decodeMessage = Schema.decodeEffect(ClientMessageJson)

const LiveRoute = HttpRouter.addAll(Effect.gen(function*() {
  const access = yield* Access
  const rooms = yield* Rooms
  const guarded = yield* asCaller
  const identity = yield* Identity
  const { publicUrl } = yield* AppConfig
  const origin = new URL(publicUrl).origin

  return [
    HttpRouter.route("GET", "/api/v1/drawings/:id/live", guarded(Effect.gen(function*() {
      const request = yield* HttpServerRequest.HttpServerRequest
      const from = request.headers["origin"]
      if (from !== undefined && from !== origin) return yield* new Forbidden({ message: says("The server expects pages opened from {origin}", { origin }) })
      const id = yield* drawingId
      const { user } = yield* CurrentCaller
      const granted = yield* access.drawing(id, "read").pipe(Effect.option)
      const socket = yield* request.upgrade.pipe(Effect.mapError(() => new Invalid({ message: says("A WebSocket connection is expected") })))
      const guestName = ((yield* query).get("name") ?? "").trim().slice(0, 60) || says("Guest")
      const peerId = crypto.randomUUID()

      yield* Effect.scoped(Effect.gen(function*() {
        // Reading is what opens the connection: without a reader, nothing written ever leaves.
        const reader = yield* socket.reader
        const writer = yield* socket.writer
        const write = (message: ServerMessage) => encodeMessage(message).pipe(Effect.orDie, Effect.flatMap((m) => writer.write(m)))
        if (Option.isNone(granted)) {
          yield* write({ _tag: "Denied", reason: says("This drawing does not exist or is not open to you") })
          return yield* writer.write(new Socket.CloseEvent(4403, "denied"))
        }
        const joined = yield* rooms.join(
          id,
          { id: peerId, userId: user?.id ?? null, name: user?.name ?? guestName, color: user?.color ?? colorFor(peerId) },
          allows(granted.value.access, "edit")
        )
        const sending = Effect.forever(Effect.flatMap(joined.outgoing, writer.writeAll))
        // Sessions, links and keys run out while the line is open. The first look closes the gap between the check and the join.
        const allowed = identity.identify(request).pipe(
          Effect.flatMap((caller) => Effect.provideService(access.drawing(id, "read"), CurrentCaller, caller)),
          Effect.match({ onFailure: () => null, onSuccess: (now) => now.access })
        )
        const watching = allowed.pipe(
          Effect.repeat({ while: (now) => now === granted.value.access, schedule: Schedule.spaced("30 seconds") })
        )
        const over = Effect.raceFirst(joined.closed, watching).pipe(
          // A browser that stopped reading would hold this message for ever.
          Effect.andThen(writer.write(new Socket.CloseEvent(4000, "rejoin")).pipe(Effect.timeoutOption("2 seconds")))
        )
        // The browser pings every 20 seconds, so a minute of silence is a dead line.
        const receiving = reader.pull.pipe(
          Effect.timeout("60 seconds"),
          Effect.flatMap((frames) =>
            Effect.forEach(frames, (frame) =>
              decodeMessage(typeof frame === "string" ? frame : new TextDecoder().decode(frame)).pipe(
                Effect.flatMap(joined.receive)
              ), { discard: true })
          ),
          Effect.forever
        )
        yield* Effect.raceAllFirst([sending, receiving, over])
      })).pipe(
        Effect.catchTag("SchemaError", (e) => Effect.logWarning("A browser sent an unreadable message", e.message)),
        Effect.catch(() => Effect.void)
      )
      return HttpServerResponse.empty()
    })))
  ]
})).pipe(Layer.provide([Access.layer, Rooms.layer, Identity.layer]))

export const RawRoutes = Layer.mergeAll(FileRoutes, LoginRoutes, LiveRoute)
