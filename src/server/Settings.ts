import { PgClient } from "@effect/sql-pg"
import { Context, Effect, Layer, Schema } from "effect"
import { BackupEvery } from "../shared/Domain.ts"
import { token } from "./Crypto.ts"
import { DbLayer } from "./Db.ts"

export const StoredAi = Schema.Struct({
  provider: Schema.Literals(["anthropic", "openai"]),
  model: Schema.String,
  baseUrl: Schema.String,
  key: Schema.String
})
export type StoredAi = typeof StoredAi.Type

const Shape = {
  secret: Schema.String,
  ai: Schema.NullOr(StoredAi),
  backupEvery: BackupEvery,
  backupError: Schema.NullOr(Schema.String)
}
type Values = { readonly [K in keyof typeof Shape]: (typeof Shape)[K]["Type"] }

/** Instance-wide values an admin changes at runtime, one row each. */
export class Settings extends Context.Service<Settings, {
  /** Signs link cookies and the login state. Generated once, kept in the database. */
  readonly secret: string
  get<K extends keyof Values>(key: K, fallback: Values[K]): Effect.Effect<Values[K]>
  set<K extends keyof Values>(key: K, value: Values[K]): Effect.Effect<void>
}>()("obstilidraw/Settings") {
  static readonly layer = Layer.effect(
    Settings,
    Effect.gen(function*() {
      const sql = yield* PgClient.PgClient
      const get = <K extends keyof Values>(key: K, fallback: Values[K]): Effect.Effect<Values[K]> =>
        sql<{ value: unknown }>`SELECT value FROM settings WHERE key = ${key}`.pipe(
          Effect.flatMap((rows) =>
            rows[0] === undefined
              ? Effect.succeed(fallback)
              : Schema.decodeUnknownEffect(Shape[key] as Schema.Codec<Values[K]>)(rows[0].value)
          ),
          Effect.orDie
        )
      const set = <K extends keyof Values>(key: K, value: Values[K]): Effect.Effect<void> =>
        (value === null
          ? sql`DELETE FROM settings WHERE key = ${key}`
          : sql`INSERT INTO settings (key, value) VALUES (${key}, ${sql.json(value)})
              ON CONFLICT (key) DO UPDATE SET value = excluded.value`).pipe(Effect.asVoid, Effect.orDie)

      yield* sql`INSERT INTO settings (key, value) VALUES ('secret', ${sql.json(token(48))}) ON CONFLICT DO NOTHING`
      return Settings.of({ secret: yield* get("secret", ""), get, set })
    })
  ).pipe(Layer.provide(DbLayer))
}
