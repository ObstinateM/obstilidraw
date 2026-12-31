import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { PgClient } from "@effect/sql-pg"
import { assert, layer } from "@effect/vitest"
import { Effect, FileSystem, Layer, Redacted } from "effect"
import { HttpServer } from "effect/http"
import { strToU8, unzipSync, zipSync } from "fflate"
import { createServer } from "node:http"
import { openZip, readEntry, repairElements, uniqueNames } from "../src/server/Archive.ts"
import { indexAfter } from "../src/shared/elements.ts"
import { AppConfig } from "../src/server/Config.ts"
import { DbLayer } from "../src/server/Db.ts"
import { Drawings } from "../src/server/Drawings.ts"
import { HttpApp } from "../src/server/Http.ts"
import { Identity, SESSION_COOKIE } from "../src/server/Identity.ts"
import { Rooms } from "../src/server/Rooms.ts"
import { CurrentCaller } from "../src/shared/Api.ts"
import type { Role } from "../src/shared/Domain.ts"

const admin = process.env["TEST_DATABASE_URL"] ?? "postgres://postgres:test@localhost:55433/postgres"
const Config = Layer.effect(AppConfig, Effect.gen(function*() {
  const name = `t_archive_${crypto.randomUUID().replaceAll("-", "")}`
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
      adminGroup: "", editorGroup: "", readerGroup: "", open: false, defaultRole: "edit", trustEmail: false
    }
  })
})).pipe(Layer.provide(NodeServices.layer), Layer.orDie)
const Server = NodeHttpServer.layer(createServer, { port: 0, host: "127.0.0.1" })
const App = Layer.mergeAll(HttpApp({ web: false }), DbLayer, Identity.layer, Drawings.layer, Rooms.layer).pipe(Layer.provideMerge(Server), Layer.provideMerge(Config))

const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"))
const dataURL = `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`
const rect = { id: "r1", type: "rectangle", x: 0, y: 0, width: 100, height: 50 }
const file = (elements: ReadonlyArray<unknown>, files: unknown = {}) => strToU8(JSON.stringify({ type: "excalidraw", version: 2, elements, appState: { viewBackgroundColor: "#fafafa" }, files }))

const person = Effect.fnUntraced(function*(name: string, role: Role = "edit") {
  const identity = yield* Identity
  const user = yield* identity.createUser({ subject: null, email: `${name}-${crypto.randomUUID()}@example.test`, name, role })
  const cookie = `${SESSION_COOKIE}=${yield* identity.openSession(user.id)}`
  const base = HttpServer.formatAddress((yield* HttpServer.HttpServer).address)
  const call = (path: string, init: RequestInit = {}) => Effect.promise(() => fetch(`${base}${path}`, { ...init, headers: { cookie, ...init.headers } }))
  const send = Effect.fnUntraced(function*(fileName: string, body: Uint8Array, collectionId?: string) {
    const query = new URLSearchParams({ name: fileName, ...(collectionId === undefined ? {} : { collectionId }) })
    const response = yield* call(`/api/v1/import?${query}`, { method: "POST", body: new Uint8Array(body) })
    return { status: response.status, body: yield* Effect.promise(() => response.json() as Promise<any>) }
  })
  const exported = Effect.gen(function*() {
    const response = yield* call("/api/v1/export.zip")
    assert.strictEqual(response.status, 200)
    return unzipSync(new Uint8Array(yield* Effect.promise(() => response.arrayBuffer())))
  })
  const as = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.provideService(effect, CurrentCaller, { user, key: null, link: null })
  return { user, call, send, exported, as }
})
const json = (bytes: Uint8Array | undefined) => JSON.parse(new TextDecoder().decode(bytes))

layer(App, { timeout: 60_000 })("Archive", (it) => {
  it.effect("gives increasing indexes, also across a change of length", () =>
    Effect.sync(() => {
      let last: string | null = null
      for (let i = 0; i < 10_000; i++) {
        const next = indexAfter(last)
        if (last !== null) assert.isTrue(next > last, `${last} then ${next}`)
        last = next
      }
      assert.strictEqual(indexAfter("az"), "b00")
      assert.strictEqual(indexAfter("a0V"), "a1")
    }))

  it.effect("completes elements and keeps the order of the file when indexes are missing or wrong", () =>
    Effect.sync(() => {
      const fixed = repairElements([
        { ...rect, id: "b", index: "a5" }, { ...rect, id: "a", index: "a1" }, { ...rect, id: "a" }, { ...rect, id: "gone", isDeleted: true }
      ], 5)
      assert.deepStrictEqual(fixed.map((e) => [e.id, e["index"]]), [["b", "a0"], ["a", "a1"]])
      assert.isTrue(fixed.every((e) => e.version === 1 && Number.isInteger(e.versionNonce) && e.isDeleted === false))
      const kept = repairElements([{ ...rect, id: "b", index: "a1" }, { ...rect, id: "a", index: "a1V" }], 5)
      assert.deepStrictEqual(kept.map((e) => e["index"]), ["a1", "a1V"])
    }))

  it.effect("names files safely and only once", () =>
    Effect.sync(() => {
      const name = uniqueNames()
      assert.strictEqual(name("../../etc/passwd", ".x"), "-..-etc-passwd.x")
      assert.strictEqual(name("Schéma"), "Schéma")
      assert.strictEqual(name("schéma"), "schéma (2)")
      assert.strictEqual(name("..."), "Sans titre")
      assert.strictEqual(name("CON"), "CON_")
    }))

  it.effect("refuses damaged zips, lies about sizes, and too many entries", () =>
    Effect.gen(function*() {
      const limits = { entries: 3, total: 1000 }
      const good = zipSync({ "a.txt": strToU8("bonjour ".repeat(50)) })
      const [entry] = yield* openZip(good, limits)
      assert.strictEqual(new TextDecoder().decode(yield* readEntry(good, entry!)), "bonjour ".repeat(50))
      yield* Effect.flip(readEntry(good, { ...entry!, size: 10 }))
      yield* Effect.flip(readEntry(good, { ...entry!, crc: 1 }))
      yield* Effect.flip(openZip(strToU8("not a zip at all, really not one"), limits))
      yield* Effect.flip(openZip(good.subarray(0, good.length - 30), limits))
      const many = zipSync({ a: strToU8("1"), b: strToU8("1"), c: strToU8("1"), d: strToU8("1") })
      assert.include((yield* Effect.flip(openZip(many, limits))).message, "Trop de fichiers")
      const bomb = zipSync({ zeros: new Uint8Array(1001) })
      assert.include((yield* Effect.flip(openZip(bomb, limits))).message, "trop lourde")
    }))

  it.effect("exports what it imported, images and accents included", () =>
    Effect.gen(function*() {
      const a = yield* person("Aline")
      const b = yield* person("Basile")
      const image = { id: "i1", type: "image", x: 5, y: 5, width: 10, height: 10, fileId: "f1" }
      const text = { id: "t1", type: "text", x: 0, y: 0, width: 80, height: 25, text: "Déjà vu, ça \u0000marche \u{1F600}", originalText: "Déjà vu, ça marche" }
      const zip = zipSync({
        "Réseau/Schéma d'été.excalidraw": file([rect, text, image], { f1: { id: "f1", mimeType: "image/png", dataURL }, unused: { dataURL } }),
        "Réseau/interne/bas.json": file([rect]),
        "Seul.excalidraw": file([rect]),
        "formes.excalidrawlib": strToU8(JSON.stringify({ type: "excalidrawlib", version: 1, library: [[rect], [rect, text]] })),
        "../dehors.excalidraw": file([rect]),
        "notes.txt": strToU8("rien"),
        "cassé.excalidraw": strToU8("{"),
        "__MACOSX/Réseau/._x.excalidraw": strToU8("x")
      })
      const sent = yield* a.send("tout.zip", zip)
      assert.strictEqual(sent.status, 200)
      assert.deepInclude(sent.body, { drawings: 3, libraries: 1, collections: 2 })
      assert.sameMembers(sent.body.skipped.map((s: { name: string }) => s.name), ["../dehors.excalidraw", "notes.txt", "cassé.excalidraw"])

      const out = yield* a.exported
      assert.sameMembers(Object.keys(out), ["Réseau/Schéma d'été.excalidraw", "Réseau - interne/bas.excalidraw", "Brouillons/Seul.excalidraw"])
      const scene = json(out["Réseau/Schéma d'été.excalidraw"])
      assert.strictEqual(scene.type, "excalidraw")
      assert.strictEqual(scene.files.f1.dataURL, dataURL)
      assert.deepStrictEqual(Object.keys(scene.files), ["f1"])
      assert.strictEqual(scene.elements.find((e: { id: string }) => e.id === "t1").text, "Déjà vu, ça marche \u{1F600}")
      assert.strictEqual(scene.appState.viewBackgroundColor, "#fafafa")

      // Whoever imports decides afterwards who may see it.
      assert.isEmpty(Object.keys(yield* b.exported))
      // The same archive again fills the same collections, with drawings of its own.
      const again = yield* a.send("tout.zip", zip)
      assert.deepInclude(again.body, { drawings: 3, collections: 0 })
      assert.include(Object.keys(yield* a.exported), "Réseau/Schéma d'été (2).excalidraw")
    }))

  it.effect("sends the work still open in a room", () =>
    Effect.gen(function*() {
      const a = yield* person("Ondine")
      const drawings = yield* Drawings
      const made = yield* a.as(drawings.create({ title: "Frais" }))
      yield* a.as(drawings.putElements(made.id, repairElements([rect], 1)))
      const out = yield* a.exported
      assert.lengthOf(json(out["Brouillons/Frais.excalidraw"]).elements, 1)
    }))

  it.effect("imports in the given collection only when the caller may edit it", () =>
    Effect.gen(function*() {
      const a = yield* person("Carole")
      const b = yield* person("Damien")
      const drawings = yield* Drawings
      const mine = (yield* a.as(drawings.create({ title: "x" }))).collectionId
      assert.strictEqual((yield* b.send("a.excalidraw", file([rect]), mine)).status, 404)
      assert.strictEqual((yield* a.send("a.excalidraw", file([rect]), mine)).body.drawings, 1)
      assert.strictEqual((yield* a.send("a.excalidraw", file([rect]), "nope")).status, 422)
      const anonymous = yield* a.call("/api/v1/import?name=a.json", { method: "POST", body: "{}", headers: { cookie: "" } })
      assert.strictEqual(anonymous.status, 401)
    }))

  it.effect("refuses a file that is not a zip, or a drawing with wrong content", () =>
    Effect.gen(function*() {
      const a = yield* person("Élodie")
      assert.strictEqual((yield* a.send("x.zip", strToU8("pas un zip du tout, vraiment pas"))).status, 422)
      for (const [name, body] of [["x.excalidraw", file([{ type: "rectangle" }])], ["x.json", strToU8("[]")], ["x.excalidrawlib", strToU8(`{"type":"excalidrawlib","library":[]}`)]] as const) {
        const { body: result } = yield* a.send(name, body)
        assert.deepInclude(result, { drawings: 0, libraries: 0 })
        assert.lengthOf(result.skipped, 1)
      }
    }))
})
