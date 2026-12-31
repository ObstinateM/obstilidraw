import { PgClient } from "@effect/sql-pg"
import { Clock, Context, Effect, Layer, Schema, Semaphore, Stream } from "effect"
import { SqlClient, type SqlError } from "effect/sql"
import { Invalid, NotFound, Upstream } from "../shared/Api.ts"
import type { Backup, BackupEvery, User } from "../shared/Domain.ts"
import { says } from "../shared/messages.ts"
import { makeZip, openZip, readEntry, type ZipError } from "./Archive.ts"
import { AppConfig } from "./Config.ts"
import { DbLayer, migrate } from "./Db.ts"
import { Rooms } from "./Rooms.ts"
import { Settings } from "./Settings.ts"
import { Storage, type StorageError } from "./Storage.ts"

const FOLDER = "backups/"
const FORMAT = 1
const BATCH = 4 * 1024 * 1024
/** Sessions stay out: a stolen backup must not open anybody's account. */
const LEFT_OUT = ["sessions", "effect_sql_migrations"]

const Manifest = Schema.Struct({
  format: Schema.Literal(FORMAT),
  app: Schema.String,
  createdAt: Schema.String,
  /** Number of the last database migration. */
  schema: Schema.Finite,
  tables: Schema.Array(Schema.Struct({
    name: Schema.String,
    columns: Schema.Array(Schema.String),
    rows: Schema.Finite
  })),
  files: Schema.Array(Schema.Struct({ key: Schema.String, mime: Schema.String, size: Schema.Finite }))
})
const ManifestJson = Schema.fromJsonString(Manifest)

const HOUR = 3600 * 1000
const at3 = (day: Date, plusDays: number): Date =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate() + plusDays, 3)

/** When the next backup is due, in local time. A date in the past means now. */
export const nextBackup = (every: typeof BackupEvery.Type, last: Date | null, now: Date): Date | null => {
  if (every === "never") return null
  if (last === null) return now
  if (every === "6h") return new Date(last.getTime() + 6 * HOUR)
  // A week counts from the night of the last one, whatever the minute it ended.
  const from = every === "daily" ? last : new Date(last.getTime() + 6.5 * 24 * HOUR)
  const tonight = at3(from, 0)
  return tonight > from ? tonight : at3(from, 1)
}

const keyFor = (now: number, suffix: string) => `${FOLDER}${new Date(now).toISOString().replace(/[:.]/g, "-")}${suffix}.zip`
const dateOf = (key: string, fallback: Date): Date => {
  const m = /(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z/.exec(key)
  return m === null ? fallback : new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`)
}

type Failure = SqlError.SqlError | StorageError | ZipError
const why = (error: Failure) => (error._tag === "SqlError" ? says("the database refused an operation") : error.message)
type Step =
  | "The storage does not answer: {why}"
  | "The backup failed: {why}"
  | "The backup could not be read: {why}"
  | "The restore failed, nothing was replaced: {why}"
const upstream = (step: Step) => (error: Failure) => new Upstream({ message: says(step, { why: why(error) }) })

export class Backups extends Context.Service<Backups, {
  /** Newest first. */
  readonly list: Effect.Effect<ReadonlyArray<Backup>, Upstream>
  readonly create: Effect.Effect<Backup, Upstream>
  /** Replaces everything on the instance. `admin` keeps their account and their sessions. */
  restore(key: string, admin: User): Effect.Effect<void, NotFound | Invalid | Upstream>
  read(key: string): Effect.Effect<Uint8Array, NotFound | Upstream>
}>()("obstilidraw/Backups") {
  static readonly layer = Layer.effect(
    Backups,
    Effect.gen(function*() {
      const sql = yield* PgClient.PgClient
      const config = yield* AppConfig
      const storage = yield* Storage
      const settings = yield* Settings
      const rooms = yield* Rooms
      const alone = yield* Semaphore.make(1)

      const forgetError = sql`DELETE FROM settings WHERE key = 'backupError'`.pipe(Effect.asVoid, Effect.orDie)

      const stored = storage.list(FOLDER).pipe(
        Effect.map((all) =>
          all.filter((s) => s.key.endsWith(".zip"))
            .map((s): Backup => ({ key: s.key, size: s.size, createdAt: dateOf(s.key, s.at) }))
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        )
      )
      const list = stored.pipe(Effect.mapError(upstream("The storage does not answer: {why}")))

      /** Every table to save, parents before children, so that a new table is never forgotten. */
      const tables = Effect.gen(function*() {
        const rows = yield* sql<{ name: string; columns: ReadonlyArray<string>; parents: ReadonlyArray<string> }>`
          SELECT c.relname AS name,
            (SELECT json_agg(a.attname ORDER BY a.attnum) FROM pg_attribute a
              WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns,
            (SELECT coalesce(json_agg(p.relname), '[]') FROM pg_constraint k JOIN pg_class p ON p.oid = k.confrelid
              WHERE k.conrelid = c.oid AND k.contype = 'f' AND p.oid <> c.oid) AS parents
          FROM pg_class c WHERE c.relnamespace = current_schema()::regnamespace AND c.relkind = 'r'
            AND NOT ${sql.in("relname", LEFT_OUT)} ORDER BY c.relname`
        const left = new Map(rows.map((r) => [r.name, r]))
        const ordered: Array<(typeof rows)[number]> = []
        while (left.size > 0) {
          const ready = Array.from(left.values()).filter((t) => !t.parents.some((p) => left.has(p)))
          if (ready.length === 0) return yield* Effect.die("The tables reference each other in a circle")
          for (const t of ready) {
            ordered.push(t)
            left.delete(t.name)
          }
        }
        return ordered
      })
      const schemaNumber = sql<{ n: number }>`SELECT coalesce(max(migration_id), 0)::int AS n FROM effect_sql_migrations`.pipe(
        Effect.map((rows) => rows[0]!.n)
      )

      const make = Effect.fnUntraced(function*(suffix: string) {
        const now = yield* Clock.currentTimeMillis
        const open = yield* rooms.online
        yield* Effect.forEach(open.keys(), (id) =>
          rooms.flush(id).pipe(Effect.catchCause((cause) => Effect.logError("A drawing could not be saved before the backup", cause))), { discard: true })

        const chunks: Array<Uint8Array> = []
        const zip = makeZip((chunk) => Effect.sync(() => void chunks.push(chunk)))
        const saved = yield* sql.withTransaction(Effect.gen(function*() {
          const all = yield* tables
          const done: Array<{ name: string; columns: ReadonlyArray<string>; rows: number }> = []
          for (const t of all) {
            let rows = 0
            yield* zip.text(
              `tables/${t.name}.jsonl`,
              // row_to_json keeps json columns as they were written, and dates to the microsecond.
              sql<{ line: string }>`SELECT row_to_json(t)::text AS line FROM ${sql(t.name)} t`.stream.pipe(
                Stream.map(({ line }) => {
                  rows++
                  return `${line.includes("\n") ? line.replaceAll("\n", " ") : line}\n`
                })
              )
            )
            done.push({ name: t.name, columns: t.columns, rows })
          }
          return {
            schema: yield* schemaNumber,
            tables: done,
            images: yield* sql<{ key: string; mime: string }>`SELECT DISTINCT ON (storage_key) storage_key AS key, mime FROM files`
          }
        })).pipe(Effect.provideService(SqlClient.BeginTransaction, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"))

        const files: Array<{ key: string; mime: string; size: number }> = []
        for (const image of saved.images) {
          const data = yield* storage.get(image.key).pipe(
            Effect.catch((e) => Effect.as(Effect.logWarning("An image is missing from the backup", image.key, e.message), null))
          )
          if (data === null) continue
          yield* zip.bytes(image.key, data)
          files.push({ ...image, size: data.length })
        }
        const manifest = yield* Schema.encodeEffect(ManifestJson)({
          format: FORMAT, app: config.version, createdAt: new Date(now).toISOString(), schema: saved.schema, tables: saved.tables, files
        }).pipe(Effect.orDie)
        yield* zip.text("manifest.json", Stream.make(manifest))
        yield* zip.end

        const body = Buffer.concat(chunks)
        const key = keyFor(now, suffix)
        yield* storage.put(key, body, "application/zip")
        return { key, size: body.length, createdAt: new Date(now) }
      })

      const prune = Effect.gen(function*() {
        for (const old of (yield* stored).slice(Math.max(1, config.backupsKept))) yield* storage.remove(old.key)
      })

      const create = alone.withPermit(
        make("").pipe(
          Effect.tap(() => prune),
          Effect.mapError(upstream("The backup failed: {why}")),
          Effect.tap(forgetError),
          Effect.tapError((e) => settings.set("backupError", e.message))
        )
      ).pipe(Effect.withSpan("Backups.create"))

      const known = Effect.fnUntraced(function*(key: string) {
        if (!(yield* list).some((b) => b.key === key)) return yield* new NotFound({ message: says("This backup no longer exists") })
      })
      const read = Effect.fnUntraced(function*(key: string) {
        yield* known(key)
        return yield* storage.get(key).pipe(Effect.mapError(upstream("The backup could not be read: {why}")))
      })

      const newer = new Invalid({ message: says("This backup comes from a newer version of Obstilidraw") })
      /** The tables of a backup, each one after those it refers to, if the database has them all. */
      const inOrderOf = Effect.fnUntraced(function*<T extends { readonly name: string; readonly columns: ReadonlyArray<string> }>(saved: ReadonlyArray<T>) {
        const here = yield* tables
        if (saved.some((t) => !t.columns.every((c) => here.find((h) => h.name === t.name)?.columns.includes(c) === true))) return yield* newer
        return here.flatMap((h) => saved.filter((t) => t.name === h.name))
      })

      /** Reads the whole archive once and checks it, before anything is replaced. */
      const verify = Effect.fnUntraced(function*(bytes: Uint8Array) {
        const wrong = (message: string) => new Invalid({ message })
        const unreadable = (e: ZipError) => wrong(e.message)
        const entries = new Map(
          (yield* openZip(bytes, { entries: 0xffff, total: Number.MAX_SAFE_INTEGER }).pipe(Effect.mapError(unreadable))).map((e) => [e.name, e])
        )
        const load = Effect.fnUntraced(function*(name: string) {
          const entry = entries.get(name)
          if (entry === undefined) return yield* wrong(says("Incomplete backup: {name} is missing", { name }))
          return yield* readEntry(bytes, entry).pipe(Effect.mapError(unreadable))
        })
        const manifest = yield* load("manifest.json").pipe(
          Effect.flatMap((raw) =>
            Schema.decodeEffect(ManifestJson)(new TextDecoder().decode(raw)).pipe(
              Effect.mapError(() => wrong(says("This file is not a backup this version of Obstilidraw can read")))
            )
          )
        )
        const current = yield* schemaNumber
        if (manifest.schema > current) return yield* newer
        // The tables of an older version are only there once `restore` has made them again.
        if (manifest.schema === current) yield* inOrderOf(manifest.tables)
        if (!["settings", "users", "collections", "drawings"].every((name) => manifest.tables.some((t) => t.name === name))) {
          return yield* wrong(says("Incomplete backup: some tables are missing"))
        }
        for (const t of manifest.tables) {
          const data = yield* load(`tables/${t.name}.jsonl`)
          let lines = 0
          for (let i = data.indexOf(10); i >= 0; i = data.indexOf(10, i + 1)) lines++
          if (lines !== t.rows) return yield* wrong(says("Incomplete backup: the table {name} has lost rows", { name: t.name }))
          yield* Effect.yieldNow
        }
        for (const f of manifest.files) {
          if (!f.key.startsWith("files/") || f.key.split("/").includes("..")) return yield* wrong(says("This backup holds a path that is refused"))
          if ((yield* load(f.key)).length !== f.size) return yield* wrong(says("Incomplete backup: {name} is damaged", { name: f.key }))
          yield* Effect.yieldNow
        }
        return { load, old: manifest.schema < current ? manifest.schema : null, files: manifest.files, tables: manifest.tables }
      })

      const fill = Effect.fnUntraced(function*(table: string, columns: ReadonlyArray<string>, data: Uint8Array) {
        const names = columns.map((c) => `"${c.replaceAll("\"", "\"\"")}"`).join(", ")
        const target = `"${table.replaceAll("\"", "\"\"")}"`
        const insert = (lines: string) =>
          sql.unsafe(
            `INSERT INTO ${target} (${names}) SELECT ${names} FROM json_populate_recordset(NULL::${target}, ($1::text)::json)`,
            [`[${lines}]`]
          )
        const decoder = new TextDecoder()
        for (let from = 0; from < data.length;) {
          let to = data.indexOf(10, Math.min(from + BATCH, data.length - 1))
          if (to < 0) to = data.length - 1
          yield* insert(decoder.decode(data.subarray(from, to)).replaceAll("\n", ","))
          from = to + 1
        }
      })

      /** The person who restores must not lock themselves out with an older list of accounts. */
      const readmit = Effect.fnUntraced(function*(me: Record<string, unknown>, sessions: ReadonlyArray<{ tokenHash: string; expiresAt: string }>) {
        const rows = yield* sql<{ id: string }>`SELECT id FROM users
          WHERE id = ${me["id"]} OR subject = ${me["subject"]} OR lower(email) = lower(${me["email"]})
          ORDER BY id = ${me["id"]} DESC, subject IS NOT DISTINCT FROM ${me["subject"]} DESC LIMIT 1`
        const id = rows[0]?.id ?? String(me["id"])
        if (rows[0] === undefined) {
          yield* sql`INSERT INTO users (id, subject, email, name, color, role, password_hash)
            VALUES (${id}, ${me["subject"]}, ${me["email"]}, ${me["name"]}, ${me["color"]}, 'admin', ${me["passwordHash"]})`
        } else {
          yield* sql`UPDATE users SET role = 'admin', disabled = false, password_hash = coalesce(${me["passwordHash"]}, password_hash),
            subject = CASE WHEN EXISTS (SELECT 1 FROM users o WHERE o.subject = ${me["subject"]} AND o.id <> ${id}) THEN subject
              ELSE coalesce(${me["subject"]}, subject) END WHERE id = ${id}`
        }
        yield* sql`INSERT INTO workspaces (id, personal_of) VALUES (${id}, ${id}) ON CONFLICT DO NOTHING`
        yield* sql`INSERT INTO workspace_members (workspace_id, user_id, access) VALUES (${id}, ${id}, 'manage') ON CONFLICT DO NOTHING`
        yield* sql`INSERT INTO collections (id, name, personal_of, workspace_id, created_by)
          VALUES (${crypto.randomUUID()}, ${says("Drafts")}, ${id}, ${id}, ${id}) ON CONFLICT (personal_of) DO NOTHING`
        for (const s of sessions) {
          yield* sql`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (${s.tokenHash}, ${id}, ${s.expiresAt}::timestamptz)`
        }
      })

      const restore = Effect.fn("Backups.restore")(function*(key: string, admin: User) {
        const bytes = yield* read(key)
        const failed = upstream("The restore failed, nothing was replaced: {why}")
        const backup = yield* verify(bytes).pipe(Effect.catchTag("SqlError", (e) => Effect.fail(failed(e))))
        // Never pruned here: the backup being restored could be the one that goes.
        yield* make("-before-restore").pipe(Effect.mapError(failed))

        const present = new Map((yield* storage.list("files/").pipe(Effect.mapError(failed))).map((s) => [s.key, s.size]))
        for (const f of backup.files) {
          if (present.get(f.key) === f.size) continue
          yield* storage.put(f.key, yield* backup.load(f.key), f.mime).pipe(Effect.mapError(failed))
        }

        yield* rooms.dropAll
        yield* sql.withTransaction(Effect.gen(function*() {
          const me = yield* sql<Record<string, unknown>>`SELECT id, subject, email, name, color, password_hash FROM users WHERE id = ${admin.id}`
          const sessions = yield* sql<{ tokenHash: string; expiresAt: string }>`
            SELECT token_hash, expires_at::text AS expires_at FROM sessions WHERE user_id = ${admin.id}`
          const all = sql.literal([...(yield* tables).map((t) => t.name), "sessions"].map((n) => `"${n}"`).join(", "))
          const upTo = (from: number, to: number) => Effect.provideService(migrate(from, to), SqlClient.SqlClient, sql)
          // An older backup goes into the tables of its time, then through the migrations made since.
          if (backup.old === null) yield* sql`TRUNCATE ${all}`
          else yield* Effect.andThen(sql`DROP TABLE ${all}`, upTo(0, backup.old))
          for (const t of yield* inOrderOf(backup.tables)) yield* fill(t.name, t.columns, yield* backup.load(`tables/${t.name}.jsonl`))
          if (backup.old !== null) yield* upTo(backup.old, Infinity)
          yield* sql`INSERT INTO settings (key, value) VALUES ('secret', ${sql.json(settings.secret)}) ON CONFLICT DO NOTHING`
          if (me[0] !== undefined) yield* readmit(me[0], sessions)
        })).pipe(Effect.catchTag("SqlError", (e) => Effect.andThen(Effect.logError("The restore was rolled back", e), Effect.fail(failed(e)))))
        yield* rooms.dropAll
        yield* forgetError
        yield* Effect.logInfo("A backup was restored", key)
      }, alone.withPermit)

      // The newest file of the storage says when the last backup was, so a restart changes nothing.
      let retryAt = 0
      const tick = Effect.gen(function*() {
        const now = yield* Clock.currentTimeMillis
        const every = yield* settings.get("backupEvery", "daily")
        if (every === "never" || now < retryAt) return
        const last = (yield* list)[0]?.createdAt ?? null
        const due = nextBackup(every, last, new Date(now))
        if (due !== null && due.getTime() <= now) yield* create
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function*() {
            retryAt = (yield* Clock.currentTimeMillis) + HOUR
            yield* Effect.logError("The scheduled backup failed, next try in an hour", cause)
          })
        )
      )
      yield* Effect.sleep("1 minute").pipe(Effect.andThen(tick), Effect.andThen(Effect.sleep("4 minutes")), Effect.forever, Effect.forkScoped)

      return Backups.of({ list, create, restore, read })
    })
  ).pipe(Layer.provide([DbLayer, Settings.layer, Storage.layer, Rooms.layer]))
}
