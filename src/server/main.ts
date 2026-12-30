import { NodeHttpServer, NodeRuntime } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { createServer } from "node:http"
import { existsSync } from "node:fs"
import { AppConfig } from "./Config.ts"
import { HttpApp } from "./Http.ts"

const Server = Layer.unwrap(Effect.gen(function*() {
  const { port } = yield* AppConfig
  return NodeHttpServer.layer(createServer, { port, gracefulShutdownTimeout: "5 seconds", websocket: { maxPayload: 25 * 1024 * 1024 } })
}))

HttpApp({ web: existsSync(new URL("../../dist/web/index.html", import.meta.url)) }).pipe(
  Layer.provide(Server),
  Layer.provide(AppConfig.layer),
  Layer.launch,
  NodeRuntime.runMain
)
