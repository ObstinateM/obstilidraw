import { ByteSize, Effect, Layer } from "effect"
import { HttpIncomingMessage, HttpMiddleware, HttpRouter, HttpServerRequest, HttpServerResponse, HttpStaticServer } from "effect/http"
import { HttpApiBuilder, HttpApiScalar } from "effect/http-api"
import { Api } from "../shared/Api.ts"
import { says } from "../shared/messages.ts"
import { ArchiveRoutes } from "./Archive.ts"
import { AppConfig } from "./Config.ts"
import { Drawings } from "./Drawings.ts"
import { AiHandlers } from "./handlers/ai.ts"
import { CollectionsHandlers } from "./handlers/collections.ts"
import { CommentsHandlers } from "./handlers/comments.ts"
import { DrawingsHandlers } from "./handlers/drawings.ts"
import { InstanceHandlers } from "./handlers/instance.ts"
import { KeysHandlers } from "./handlers/keys.ts"
import { LibrariesHandlers } from "./handlers/libraries.ts"
import { PeopleHandlers } from "./handlers/people.ts"
import { SharingHandlers } from "./handlers/sharing.ts"
import { SystemHandlers } from "./handlers/system.ts"
import { WorkspacesHandlers } from "./handlers/workspaces.ts"
import { IdentifyLayer } from "./Identity.ts"
import { McpLayer } from "./Mcp.ts"
import { RawRoutes } from "./Routes.ts"

const Handlers = Layer.mergeAll(
  SystemHandlers, DrawingsHandlers, CollectionsHandlers, WorkspacesHandlers, SharingHandlers, PeopleHandlers,
  CommentsHandlers, LibrariesHandlers, KeysHandlers, AiHandlers, InstanceHandlers
)

const ApiRoutes = HttpApiBuilder.layer(Api, { openapiPath: "/api/v1/openapi.json" }).pipe(
  Layer.provide(Handlers),
  Layer.provide(IdentifyLayer)
)

const page = [
  "default-src 'self'",
  // Excalidraw compiles its font subsetter from WebAssembly.
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "frame-src 'self' blob: https:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'"
].join("; ")

/**
 * Protects every route: a page of another site, even on a sibling domain that
 * shares the cookie, cannot make the browser of a signed-in person write here.
 */
const Guard = HttpRouter.middleware(
  Effect.gen(function*() {
    const { publicUrl } = yield* AppConfig
    const origin = new URL(publicUrl).origin
    return (httpEffect) =>
      Effect.gen(function*() {
        const request = yield* HttpServerRequest.HttpServerRequest
        const from = request.headers["origin"]
        const path = request.url.split("?")[0]!
        if (
          request.method !== "GET" && request.method !== "HEAD" && from !== undefined && from !== origin &&
          // Signing somebody in from another site needs no cookie.
          (path.startsWith("/auth/") || (request.headers["authorization"] === undefined && request.headers["cookie"] !== undefined))
        ) {
          return HttpServerResponse.jsonUnsafe({
            _tag: "Forbidden",
            message: says("The server expects pages opened from {origin}. If you use another address, set it in PUBLIC_URL.", { origin })
          }, { status: 403 })
        }
        // Without a limit, anybody could fill the memory. Imports raise it for themselves.
        const response = yield* Effect.provideService(httpEffect, HttpIncomingMessage.MaxBodySize, ByteSize.mebibytes(25))
        const isPage = (response.headers["content-type"] ?? "").startsWith("text/html")
        const headers: Record<string, string> = {
          "x-content-type-options": "nosniff",
          "referrer-policy": "same-origin"
        }
        if (isPage && !path.startsWith("/api/")) {
          // Only the embed page may be shown inside another site.
          headers["content-security-policy"] = path.startsWith("/e/") ? page : `${page}; frame-ancestors 'self'`
        }
        if (path.startsWith("/assets/")) headers["cache-control"] = "public, max-age=31536000, immutable"
        // Without "private", Cloudflare keeps .js and .png answers for hours, refusals included.
        else if (response.headers["cache-control"] === undefined) headers["cache-control"] = "private, no-cache"
        return HttpServerResponse.setHeaders(response, headers)
      })
  }),
  { global: true }
)

const Web = HttpStaticServer.layer({ root: new URL("../../dist/web", import.meta.url).pathname, spa: true })
const NoSuchCall = HttpRouter.add(
  "*",
  "/api/*",
  HttpServerResponse.jsonUnsafe({ _tag: "NotFound", message: says("This call does not exist") }, { status: 404 })
)

const Housekeeping = Layer.effectDiscard(Effect.gen(function*() {
  const drawings = yield* Drawings
  yield* drawings.sweep.pipe(
    Effect.catchCause((cause) => Effect.logError("Old drawings could not be erased", cause)),
    Effect.andThen(Effect.sleep("6 hours")),
    Effect.forever,
    Effect.forkScoped
  )
})).pipe(Layer.provide(Drawings.layer))

const Routes = (web: boolean) =>
  Layer.mergeAll(
    ApiRoutes,
    HttpApiScalar.layer(Api, { path: "/api/v1/docs" }),
    RawRoutes,
    ArchiveRoutes,
    McpLayer,
    NoSuchCall,
    Guard,
    Housekeeping,
    ...(web ? [Web] : [])
  )

export const HttpApp = (options: { readonly web: boolean }) =>
  HttpRouter.serve(Routes(options.web), {
    middleware: HttpMiddleware.compression({ levels: { br: 4 } }),
    disableLogger: true
  })
