import { Effect, Layer } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { Api, Upstream } from "../../shared/Api.ts"
import { says } from "../../shared/messages.ts"
import { Backups } from "../Backup.ts"
import { AppConfig } from "../Config.ts"
import { Identity, requireAdmin } from "../Identity.ts"
import { asCaller } from "../Routes.ts"
import { Settings } from "../Settings.ts"
import { Storage } from "../Storage.ts"

const Group = HttpApiBuilder.group(Api, "instance", Effect.fn(function*(handlers) {
  const backups = yield* Backups
  const config = yield* AppConfig
  const settings = yield* Settings
  const storage = yield* Storage

  return handlers.handleAll({
    status: Effect.fn(function*() {
      yield* requireAdmin
      const found = yield* Effect.result(backups.list)
      return {
        backups: found._tag === "Success" ? found.success : [],
        every: yield* settings.get("backupEvery", "daily"),
        keep: config.backupsKept,
        storage: storage.label,
        issuer: config.oidc?.issuer ?? null,
        lastError: found._tag === "Failure" ? found.failure.message : yield* settings.get("backupError", null)
      }
    }),
    schedule: Effect.fn(function*({ payload }) {
      yield* requireAdmin
      yield* settings.set("backupEvery", payload.every)
    }),
    backup: Effect.fn(function*() {
      yield* requireAdmin
      return yield* backups.create
    }),
    restore: Effect.fn(function*({ payload }) {
      const admin = yield* requireAdmin
      // Leaving the page in the middle must not leave the work half done.
      yield* Effect.uninterruptible(backups.restore(payload.key, admin))
    }),
    testStorage: Effect.fn(function*() {
      yield* requireAdmin
      const key = `tests/${crypto.randomUUID()}`
      const sent = crypto.getRandomValues(new Uint8Array(64))
      yield* storage.put(key, sent, "application/octet-stream")
      const received = yield* storage.get(key).pipe(Effect.onError(() => Effect.ignore(storage.remove(key))))
      yield* storage.remove(key)
      if (Buffer.compare(sent, received) !== 0) return yield* new Upstream({ message: says("The storage did not give back what it was given") })
    }, Effect.catchTag("StorageError", (e) => Effect.fail(new Upstream({ message: e.message }))))
  })
}))

const Download = HttpRouter.addAll(Effect.gen(function*() {
  const backups = yield* Backups
  const guarded = yield* asCaller
  return [
    HttpRouter.route("GET", "/api/v1/instance/backups/file", guarded(Effect.gen(function*() {
      yield* requireAdmin
      const request = yield* HttpServerRequest.HttpServerRequest
      const key = new URL(request.url, "http://local").searchParams.get("key") ?? ""
      const data = yield* backups.read(key)
      return HttpServerResponse.uint8Array(data, {
        contentType: "application/zip",
        headers: {
          "content-disposition": `attachment; filename="obstilidraw-${key.split("/").at(-1)}"`,
          "cache-control": "private, no-store"
        }
      })
    }).pipe(
      Effect.catchTag("Upstream", (e) =>
        Effect.succeed(HttpServerResponse.jsonUnsafe({ _tag: e._tag, message: e.message }, { status: 502 })))
    )))
  ]
}))

export const InstanceHandlers = Layer.mergeAll(Group, Download).pipe(
  Layer.provide([Backups.layer, Settings.layer, Storage.layer, Identity.layer])
)
