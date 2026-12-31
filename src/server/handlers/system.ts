import { PgClient } from "@effect/sql-pg"
import { Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api, CurrentCaller } from "../../shared/Api.ts"
import { AppConfig } from "../Config.ts"
import { DbLayer } from "../Db.ts"
import { Passwords } from "../Passwords.ts"
import { Settings } from "../Settings.ts"

export const SystemHandlers = HttpApiBuilder.group(Api, "system", Effect.fn(function*(handlers) {
  const sql = yield* PgClient.PgClient
  const config = yield* AppConfig
  const settings = yield* Settings
  const passwords = yield* Passwords
  return handlers.handleAll({
    health: () => sql`SELECT 1`.pipe(Effect.orDie, Effect.as({ status: "ok" as const, version: config.version })),
    me: Effect.fn(function*() {
      const { user } = yield* CurrentCaller
      const rows = user === null
        ? []
        : yield* sql<{ id: string; ownAi: boolean; hasPassword: boolean }>`SELECT c.id, u.ai IS NOT NULL AS own_ai, u.password_hash IS NOT NULL AS has_password FROM collections c
            JOIN users u ON u.id = c.personal_of WHERE u.id = ${user.id}`
      const ai = config.ai !== null || (rows[0]?.ownAi ?? false) || (yield* settings.get("ai", null)) !== null
      return {
        user,
        instance: {
          name: config.name,
          version: config.version,
          url: config.publicUrl,
          loginLabel: config.oidc?.label ?? null,
          passwords: config.passwords,
          setup: user === null && (yield* passwords.empty),
          ai
        },
        personalCollectionId: rows[0]?.id ?? null,
        hasPassword: config.passwords && (rows[0]?.hasPassword ?? false)
      }
    }, Effect.orDie)
  })
})).pipe(Layer.provide([DbLayer, Passwords.layer, Settings.layer]))
