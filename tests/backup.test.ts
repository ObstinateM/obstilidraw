import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { PgClient } from "@effect/sql-pg"
import { assert, layer } from "@effect/vitest"
import { Effect, FileSystem, Layer, Redacted } from "effect"
import { TestClock } from "effect/testing"
import { HttpServer } from "effect/http"
import { strToU8, unzipSync, zipSync } from "fflate"
import { createServer } from "node:http"
import { Backups, nextBackup } from "../src/server/Backup.ts"
import { AppConfig } from "../src/server/Config.ts"
import { DbLayer } from "../src/server/Db.ts"
import { Drawings } from "../src/server/Drawings.ts"
import { HttpApp } from "../src/server/Http.ts"
import { Identity, SESSION_COOKIE } from "../src/server/Identity.ts"
import { Rooms } from "../src/server/Rooms.ts"
import { Settings } from "../src/server/Settings.ts"
import { Storage } from "../src/server/Storage.ts"
import { CurrentCaller } from "../src/shared/Api.ts"
import type { Element, Role } from "../src/shared/Domain.ts"

const admin = process.env["TEST_DATABASE_URL"] ?? "postgres://postgres:test@localhost:55433/postgres"
const Config = Layer.effect(AppConfig, Effect.gen(function*() {
  const name = `t_backup_${crypto.randomUUID().replaceAll("-", "")}`
  const run = (statement: string) =>
    Effect.flatMap(PgClient.PgClient, (sql) => sql.unsafe(statement)).pipe(Effect.provide(PgClient.layer({ url: Redacted.make(admin) })), Effect.orDie)
  yield* Effect.acquireRelease(run(`CREATE DATABASE ${name}`), () => run(`DROP DATABASE ${name} WITH (FORCE)`))
  const path = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({ prefix: "obstilidraw-test-" })
  const url = new URL(admin)
  url.pathname = `/${name}`
  return AppConfig.of({
    port: 0, publicUrl: "http://localhost:3000", name: "Test", version: "9.9.9", databaseUrl: Redacted.make(url.href),
    storage: { kind: "disk", path }, backupsKept: 3, ai: null,
    passwords: false,
  oidc: {
      issuer: "http://127.0.0.1:1/", clientId: "obstilidraw", clientSecret: Redacted.make("x"), label: "SSO", scopes: "openid", groupsClaim: "groups",
      adminGroup: "", memberGroups: [], open: false, trustEmail: false
    }
  })
})).pipe(Layer.provide(NodeServices.layer), Layer.orDie)
const Server = NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" })
const App = Layer.mergeAll(HttpApp({ web: false }), DbLayer, Identity.layer, Drawings.layer, Rooms.layer, Backups.layer, Settings.layer, Storage.layer).pipe(
  Layer.provideMerge(Server), Layer.provideMerge(Config), Layer.provide(NodeServices.layer)
)

const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"))
const element = (id: string, more: Record<string, unknown> = {}): Element => ({
  id, type: "rectangle", x: 0, y: 0, width: 10, height: 10, version: 1, versionNonce: 1, isDeleted: false, index: "a0", ...more
})

const person = Effect.fnUntraced(function*(name: string, role: Role = "admin") {
  const identity = yield* Identity
  const user = yield* identity.createUser({ subject: `sub-${crypto.randomUUID()}`, email: `${crypto.randomUUID()}@example.test`, name, role })
  const cookie = `${SESSION_COOKIE}=${yield* identity.openSession(user.id)}`
  const base = HttpServer.formatAddress((yield* HttpServer.HttpServer).address)
  const call = (path: string, method = "GET", body?: unknown) =>
    Effect.promise(() => fetch(`${base}/api/v1${path}`, {
      method, headers: { cookie, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }))
  const as = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.provideService(effect, CurrentCaller, { user, key: null, link: null })
  return { user, call, as }
})
const at = (text: string) => new Date(text)

layer(App, { timeout: 60_000, excludeTestServices: true })("Backup", (it) => {
  it.effect("knows when the next one is due", () =>
    Effect.sync(() => {
      const now = at("2026-03-10T12:00:00")
      assert.isNull(nextBackup("never", null, now))
      assert.deepStrictEqual(nextBackup("daily", null, now), now)
      assert.deepStrictEqual(nextBackup("6h", at("2026-03-10T09:00:00"), now), at("2026-03-10T15:00:00"))
      assert.deepStrictEqual(nextBackup("daily", at("2026-03-10T03:00:20"), now), at("2026-03-11T03:00:00"))
      assert.deepStrictEqual(nextBackup("daily", at("2026-03-10T01:00:00"), now), at("2026-03-10T03:00:00"))
      assert.deepStrictEqual(nextBackup("weekly", at("2026-03-10T03:00:20"), now), at("2026-03-17T03:00:00"))
    }))

  it.effect("brings everything back, and the admin stays signed in", () =>
    Effect.gen(function*() {
      const sql = yield* PgClient.PgClient
      const drawings = yield* Drawings
      const rooms = yield* Rooms
      const backups = yield* Backups
      const settings = yield* Settings
      const storage = yield* Storage
      const a = yield* person("Zoé Lefèvre")
      const made = yield* a.as(drawings.create({ title: "Été à la plage", elements: [element("one", { fileId: "img", type: "image" })] }))
      yield* a.as(drawings.putFile(made.id, "img", { mime: "image/png", data: PNG }))
      // Still in memory only when the backup starts.
      const words = "Çà et là, \"guillemets\" \\ antislash\nligne \u{1F600}"
      yield* a.as(drawings.putElements(made.id, [element("two", { type: "text", text: words, index: "a1" })]))
      const users = () => sql<{ row: string }>`SELECT row_to_json(u)::text AS row FROM users u ORDER BY id`
      const before = yield* users()
      const [saved] = yield* sql<{ key: string }>`SELECT storage_key AS key FROM files`

      // As version 0.3 would have saved it.

      const backup = yield* backups.create
      assert.isNull(yield* settings.get("backupError", null))
      const content = unzipSync(yield* backups.read(backup.key))
      assert.include(new TextDecoder().decode(content["tables/settings.jsonl"]), `"secret"`)
      assert.isUndefined(content["tables/sessions.jsonl"])

      // Everything after the backup goes away, what was lost comes back.
      const b = yield* person("Arrivé après")
      const later = yield* b.as(drawings.create({ title: "Après" }))
      yield* a.as(drawings.putElements(made.id, [element("two", { isDeleted: true, version: 9 })]))
      yield* a.as(drawings.update(made.id, { title: "Changé" }))
      yield* storage.remove(saved!.key)
      yield* sql`UPDATE users SET role = 'member' WHERE id = ${a.user.id}`
      yield* sql`UPDATE users SET role = 'admin' WHERE id = ${a.user.id}`

      const response = yield* a.call("/instance/restore", "POST", { key: backup.key })
      assert.isTrue(response.ok, yield* Effect.promise(() => response.text()))

      const back = yield* a.as(drawings.get(made.id))
      assert.strictEqual(back.title, "Été à la plage")
      assert.strictEqual(back.elements.find((e) => e.id === "two")?.["text"], words)
      assert.deepStrictEqual(new Uint8Array((yield* a.as(drawings.file(made.id, "img"))).data), PNG)
      yield* Effect.flip(a.as(drawings.get(later.id)))
      assert.strictEqual((yield* a.call("/instance")).status, 200)
      assert.strictEqual((yield* b.call("/instance")).status, 401)
      const strip = (rows: ReadonlyArray<{ row: string }>) => rows.map((r) => ({ ...JSON.parse(r.row), last_seen_at: null }))
      assert.deepStrictEqual(strip(yield* users()), strip(before))
      assert.isTrue((yield* backups.list).some((x) => x.key.includes("before-restore")))
      yield* Effect.flip(rooms.current(later.id))
    }))

  it.effect("lets back in an admin the backup does not know", () =>
    Effect.gen(function*() {
      const backups = yield* Backups
      const backup = yield* backups.create
      const c = yield* person("Nouvelle")
      const response = yield* c.call("/instance/restore", "POST", { key: backup.key })
      assert.isTrue(response.ok)
      assert.strictEqual((yield* c.call("/instance")).status, 200)
      yield* c.as((yield* Drawings).create({ title: "Toujours là" }))
    }))

  it.effect("takes a backup made when collections belonged to a team", () =>
    Effect.gen(function*() {
      const sql = yield* PgClient.PgClient
      const backups = yield* Backups
      const storage = yield* Storage
      const drawings = yield* Drawings
      const a = yield* person("Ancienne")
      const b = yield* person("Lecteur", "member")
      const team = crypto.randomUUID()
      yield* sql`INSERT INTO collections (id, name, workspace_id, created_by) VALUES (${team}, 'Équipe', ${a.user.id}, ${a.user.id})`
      const made = yield* a.as(drawings.create({ title: "Commun", collectionId: team }))
      // Until version 0.3 the server stored its words in French.
      yield* sql`UPDATE collections SET name = 'Brouillons' WHERE personal_of = ${a.user.id}`
      yield* sql`UPDATE versions SET summary = '1 ajouté, 2 modifiés, 3 supprimés' WHERE drawing_id = ${made.id}`
      const whole = unzipSync(yield* backups.read((yield* backups.create).key))
      const manifest = JSON.parse(new TextDecoder().decode(whole["manifest.json"]))
      const rows = (name: string) => new TextDecoder().decode(whole[`tables/${name}.jsonl`]).split("\n").filter((l) => l !== "").map((l) => JSON.parse(l))
      const { "tables/workspace_members.jsonl": _, "tables/workspaces.jsonl": __, ...rest } = whole
      const lines = (all: ReadonlyArray<object>) => strToU8(all.map((r) => `${JSON.stringify(r)}\n`).join(""))
      const old = {
        ...rest,
        "tables/users.jsonl": lines(rows("users").map((u) => ({ ...u, role: u.id === b.user.id ? "read" : u.role === "member" ? "edit" : u.role }))),
        "tables/collections.jsonl": lines(rows("collections").map(({ workspace_id: _, ...c }) => ({ ...c, team_access: null }))),
        "tables/collection_members.jsonl": lines([{ collection_id: team, user_id: b.user.id, access: "edit" }]),
        "manifest.json": strToU8(JSON.stringify({
          ...manifest,
          schema: 2,
          tables: [
            { name: "collection_members", columns: ["collection_id", "user_id", "access"], rows: 1 },
            ...manifest.tables.filter((t: { name: string }) => !t.name.startsWith("workspace")).map((t: { name: string; columns: Array<string> }) =>
              t.name === "collections" ? { ...t, columns: [...t.columns.filter((c) => c !== "workspace_id"), "team_access"] }
                : t.name === "invites" ? { ...t, columns: [...t.columns.filter((c) => c !== "workspace_id"), "collection_id"] }
                : t.name === "libraries" ? { ...t, columns: [...t.columns.filter((c) => c !== "workspace_id"), "shared"] } : t)
          ]
        }))
      }
      const key = "backups/2020-01-02T00-00-00-000Z.zip"
      yield* storage.put(key, zipSync(old), "application/zip")
      const answer = yield* a.call("/instance/restore", "POST", { key })
      assert.isTrue(answer.ok, yield* Effect.promise(() => answer.text()))
      yield* storage.remove(key)

      const owners = yield* sql<{ workspaceId: string }>`SELECT workspace_id FROM collections WHERE id = ${team}`
      assert.strictEqual(owners[0]?.workspaceId, a.user.id)
      const seen = yield* b.as(drawings.get(made.id))
      assert.deepInclude(seen, { title: "Commun", access: "comment", workspaceAccess: null })
      const summaries = yield* sql<{ summary: string }>`SELECT DISTINCT summary FROM versions WHERE drawing_id = ${made.id}`
      assert.deepStrictEqual(summaries.map((v) => v.summary), ["1 added, 2 changed, 3 deleted"])
      assert.strictEqual((yield* sql`SELECT 1 FROM collections WHERE name = 'Brouillons'`).length, 0)
      // The database is the same as before: the next backup and the next restore work.
      const next = yield* backups.create
      assert.isTrue((yield* a.call("/instance/restore", "POST", { key: next.key })).ok)
      assert.strictEqual((yield* b.as(drawings.get(made.id))).access, "comment")
      const left = yield* sql`SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND column_name IN ('team_access')
        UNION ALL SELECT 1 FROM information_schema.tables WHERE table_name = 'collection_members'`
      assert.lengthOf(left, 0)
    }))

  it.effect("takes a backup made when every workspace was a person", () =>
    Effect.gen(function*() {
      const sql = yield* PgClient.PgClient
      const backups = yield* Backups
      const storage = yield* Storage
      const drawings = yield* Drawings
      const a = yield* person("Hôte")
      const b = yield* person("Invitée", "member")
      yield* sql`INSERT INTO workspace_members (workspace_id, user_id, access) VALUES (${a.user.id}, ${b.user.id}, 'edit')`
      const made = yield* a.as(drawings.create({ title: "Chez moi" }))
      yield* sql`INSERT INTO libraries (id, owner_id, name, workspace_id) VALUES (${crypto.randomUUID()}, ${a.user.id}, 'Formes', ${a.user.id})`
      const whole = unzipSync(yield* backups.read((yield* backups.create).key))
      const manifest = JSON.parse(new TextDecoder().decode(whole["manifest.json"]))
      const { "tables/workspaces.jsonl": _, ...rest } = whole
      type Row = Record<string, unknown>
      const rows = (name: string): Array<Row> => new TextDecoder().decode(whole[`tables/${name}.jsonl`]).split("\n").filter((l) => l !== "").map((l) => JSON.parse(l))
      const lines = (all: ReadonlyArray<object>) => strToU8(all.map((r) => `${JSON.stringify(r)}\n`).join(""))
      const owned = ({ workspace_id, ...r }: Row) => ({ ...r, owner_id: workspace_id })
      const guests = rows("workspace_members").filter((m) => m["workspace_id"] !== m["user_id"])
      const old = {
        ...rest,
        "tables/collections.jsonl": lines(rows("collections").map(owned)),
        "tables/workspace_members.jsonl": lines(guests.map(owned)),
        "tables/libraries.jsonl": lines(rows("libraries").map(({ workspace_id, ...l }) => ({ ...l, shared: workspace_id !== null }))),
        "manifest.json": strToU8(JSON.stringify({
          ...manifest,
          schema: 4,
          tables: manifest.tables.filter((t: { name: string }) => t.name !== "workspaces").map((t: { name: string; columns: Array<string>; rows: number }) => ({
            ...t,
            rows: t.name === "workspace_members" ? guests.length : t.rows,
            columns: t.columns.map((c) =>
              c !== "workspace_id" || t.name === "invites" ? c : t.name === "libraries" ? "shared" : "owner_id")
          }))
        }))
      }
      const key = "backups/2020-01-03T00-00-00-000Z.zip"
      yield* storage.put(key, zipSync(old), "application/zip")
      const answer = yield* a.call("/instance/restore", "POST", { key })
      assert.isTrue(answer.ok, yield* Effect.promise(() => answer.text()))
      yield* storage.remove(key)
      assert.deepInclude(yield* a.as(drawings.get(made.id)), { access: "manage", workspaceAccess: "manage" })
      assert.deepInclude(yield* b.as(drawings.get(made.id)), { access: "edit", workspaceAccess: "edit" })
      const shapes = yield* sql<{ workspaceId: string }>`SELECT workspace_id FROM libraries WHERE name = 'Formes'`
      assert.deepStrictEqual(shapes.map((l) => l.workspaceId), [a.user.id])
    }))

  it.effect("touches nothing when the archive is not whole", () =>
    Effect.gen(function*() {
      const backups = yield* Backups
      const storage = yield* Storage
      const drawings = yield* Drawings
      const a = yield* person("Prudence")
      const made = yield* a.as(drawings.create({ title: "Précieux" }))
      const good = unzipSync(yield* backups.read((yield* backups.create).key))
      const manifest = JSON.parse(new TextDecoder().decode(good["manifest.json"]))
      const { "tables/users.jsonl": _, ...without } = good
      const cut = good["tables/drawings.jsonl"]!
      const bad: Record<string, Record<string, Uint8Array>> = {
        "missing table": without,
        "lost rows": { ...good, "tables/drawings.jsonl": cut.subarray(0, cut.indexOf(10)) },
        "newer schema": { ...good, "manifest.json": strToU8(JSON.stringify({ ...manifest, schema: 9999 })) },
        "other format": { ...good, "manifest.json": strToU8(JSON.stringify({ ...manifest, format: 2 })) },
        "unknown column": { ...good, "manifest.json": strToU8(JSON.stringify({ ...manifest, tables: manifest.tables.map((t: object) => ({ ...t, columns: ["x; drop"] })) })) },
        "escaping path": { ...good, "manifest.json": strToU8(JSON.stringify({ ...manifest, files: [{ key: "files/../../x", mime: "a", size: 1 }] })) }
      }
      const count = Effect.map(backups.list, (l) => l.length)
      for (const [name, content] of Object.entries(bad)) {
        const key = "backups/2020-01-01T00-00-00-000Z.zip"
        yield* storage.put(key, zipSync(content), "application/zip")
        const known = yield* count
        assert.strictEqual((yield* Effect.flip(backups.restore(key, a.user)))._tag, "Invalid", name)
        assert.strictEqual(yield* count, known, `${name}: no safety backup is needed`)
      }
      // Correct on paper, refused by the database: the transaction gives everything back.
      const lines = new TextDecoder().decode(good["tables/users.jsonl"]).replace(/"role":"admin"/, `"role":"king"`)
      yield* storage.put("backups/2020-01-01T00-00-00-000Z.zip", zipSync({ ...good, "tables/users.jsonl": strToU8(lines) }), "application/zip")
      assert.strictEqual((yield* Effect.flip(backups.restore("backups/2020-01-01T00-00-00-000Z.zip", a.user)))._tag, "Upstream")
      yield* storage.remove("backups/2020-01-01T00-00-00-000Z.zip")
      assert.strictEqual((yield* a.as(drawings.get(made.id))).title, "Précieux")
    }))

  it.effect("keeps only the newest ones", () =>
    Effect.gen(function*() {
      const backups = yield* Backups
      for (let i = 0; i < 4; i++) {
        yield* backups.create
        yield* Effect.promise(() => new Promise((done) => setTimeout(done, 5)))
      }
      const list = yield* backups.list
      assert.lengthOf(list, 3)
      assert.deepStrictEqual(list.map((b) => b.createdAt.getTime()), list.map((b) => b.createdAt.getTime()).toSorted((x, y) => y - x))
    }))

  it.effect("is for admins only, and downloads nothing but backups", () =>
    Effect.gen(function*() {
      const a = yield* person("Admin")
      const e = yield* person("Membre", "member")
      const { key } = yield* (yield* Backups).create
      const url = (k: string) => `/instance/backups/file?key=${encodeURIComponent(k)}`
      const file = yield* a.call(url(key))
      assert.strictEqual(file.headers.get("content-type"), "application/zip")
      assert.property(unzipSync(new Uint8Array(yield* Effect.promise(() => file.arrayBuffer()))), "manifest.json")
      for (const wrong of ["", "../x", `${key}/../../x`, "files/x"]) assert.strictEqual((yield* a.call(url(wrong))).status, 404)
      assert.strictEqual((yield* e.call(url(key))).status, 403)
      assert.strictEqual((yield* e.call("/instance")).status, 403)
      assert.strictEqual((yield* e.call("/instance/restore", "POST", { key })).status, 403)
      assert.isTrue((yield* a.call("/instance/storage", "POST")).ok)
      assert.isTrue((yield* a.call("/instance/backups", "PUT", { every: "weekly" })).ok)
      const answer = yield* a.call("/instance")
      const status = yield* Effect.promise(() => answer.json() as Promise<any>)
      assert.deepInclude(status, { every: "weekly", keep: 3, lastError: null })
      assert.strictEqual(status.backups[0].key, key)
    }))
})

layer(App, { timeout: 60_000 })("Backup schedule", (it) => {
  it.effect("runs by itself, and only when one is due", () =>
    Effect.gen(function*() {
      const backups = yield* Backups
      // The work waits for the disk and the database, and their drivers for the clock of the test: both move together.
      const minutes = Effect.fnUntraced(function*(n: number, expected: number, step = 1) {
        for (let i = 0; i < n; i += step) {
          yield* TestClock.adjust(`${step} minutes`)
          yield* Effect.promise(() => new Promise((done) => setTimeout(done, 10)))
        }
        // On a busy machine this clock can outrun the database: the backup then fails, and is tried again an hour later.
        for (let i = 0; i < 400 && (yield* backups.list).length < expected; i++) {
          yield* TestClock.adjust("1 minute")
          yield* Effect.promise(() => new Promise((done) => setTimeout(done, 50)))
        }
        assert.lengthOf(yield* backups.list, expected)
      })
      yield* (yield* Settings).set("backupEvery", "6h")
      yield* minutes(15, 1)
      // Nothing is due in there: one step for each check is enough, and keeps slow machines within the time limit.
      yield* minutes(300, 1, 5)
      yield* minutes(75, 2)
      assert.isNull(yield* (yield* Settings).get("backupError", null))
    }))
})
