/** For an admin who lost their password: node src/server/reset-password.ts <e-mail> prints a link to choose another one. */
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Console, Effect, Layer } from "effect"
import { AppConfig } from "./Config.ts"
import { Passwords } from "./Passwords.ts"

const email = process.argv[2]

Effect.gen(function*() {
  if (email === undefined) return yield* Console.error("Usage: node src/server/reset-password.ts <e-mail>")
  const passwords = yield* Passwords
  const { url } = yield* passwords.resetLink({ email })
  yield* Console.log(`Open this within a day to choose a new password:\n${url}`)
}).pipe(
  Effect.catchTag(["Invalid", "NotFound"], (e) => Console.error(e.message)),
  Effect.provide(Passwords.layer.pipe(Layer.provide([AppConfig.layer, NodeServices.layer]))),
  NodeRuntime.runMain
)
