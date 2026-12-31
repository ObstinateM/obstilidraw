import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { PgClient } from "@effect/sql-pg"
import { assert, layer } from "@effect/vitest"
import { Effect, FileSystem, Layer, Redacted } from "effect"
import { HttpServer } from "effect/http"
import { createServer, type IncomingHttpHeaders } from "node:http"
import type { AddressInfo } from "node:net"
import { Ai, cleanMermaid, isPublicAddress, pngOf, publicLookup, refusedUrl, sealHtml } from "../src/server/Ai.ts"
import { AppConfig } from "../src/server/Config.ts"
import { DbLayer } from "../src/server/Db.ts"
import { HttpApp } from "../src/server/Http.ts"
import { Identity, SESSION_COOKIE } from "../src/server/Identity.ts"
import type { Role } from "../src/shared/Domain.ts"

const admin = process.env["TEST_DATABASE_URL"] ?? "postgres://postgres:test@localhost:55433/postgres"
const Config = Layer.effect(AppConfig, Effect.gen(function*() {
  const name = `t_ai_${crypto.randomUUID().replaceAll("-", "")}`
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
const App = Layer.mergeAll(HttpApp({ web: false }), DbLayer, Identity.layer, Ai.layer).pipe(Layer.provideMerge(Server), Layer.provideMerge(Config))

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
const KEY = "sk-fake-for-tests"

interface Seen {
  readonly url: string
  readonly headers: IncomingHttpHeaders
  readonly body: any
}
/** A local stand-in for both providers: it answers the given replies in order. */
const provider = Effect.fnUntraced(function*(replies: ReadonlyArray<string | { readonly status: number; readonly location?: string }>) {
  const seen: Array<Seen> = []
  const server = createServer((request, response) => {
    const chunks: Array<Buffer> = []
    request.on("data", (c: Buffer) => chunks.push(c)).on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString() || "null")
      const reply = replies[Math.min(seen.length, replies.length - 1)]!
      seen.push({ url: request.url ?? "", headers: request.headers, body })
      if (typeof reply !== "string") {
        response.writeHead(reply.status, { "content-type": "application/json", ...(reply.location === undefined ? {} : { location: reply.location }) })
        return response.end(JSON.stringify({ type: "error", error: { type: "some_error", message: `leaked ${KEY}` } }))
      }
      response.writeHead(200, { "content-type": "application/json" })
      response.end(JSON.stringify(
        request.url?.startsWith("/v1/messages")
          ? {
            id: "msg_1", type: "message", role: "assistant", model: "m", content: [{ type: "text", text: reply, citations: null }], stop_reason: "end_turn",
            stop_sequence: null, stop_details: null, container: null, context_management: null,
            usage: { input_tokens: 1, output_tokens: 1, cache_creation: null, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, inference_geo: null, server_tool_use: null, service_tier: null }
          }
          : { id: "c1", object: "chat.completion", model: "m", created: 1, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: reply } }] }
      ))
    })
  })
  yield* Effect.acquireRelease(
    Effect.promise(() => new Promise<void>((done) => server.listen(0, "127.0.0.1", done))),
    () => Effect.sync(() => { server.closeAllConnections(); server.close() })
  )
  return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
})

const person = Effect.fnUntraced(function*(role: Role = "edit") {
  const identity = yield* Identity
  const user = yield* identity.createUser({ subject: null, email: `${crypto.randomUUID()}@example.test`, name: "Test", role })
  const cookie = `${SESSION_COOKIE}=${yield* identity.openSession(user.id)}`
  const base = HttpServer.formatAddress((yield* HttpServer.HttpServer).address)
  const call = Effect.fnUntraced(function*(path: string, method = "GET", body?: unknown) {
    const response = yield* Effect.promise(() => fetch(`${base}/api/v1/ai${path}`, {
      method, headers: { cookie, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }))
    const text = yield* Effect.promise(() => response.text())
    return { status: response.status, text, body: text === "" ? null : JSON.parse(text) }
  })
  return { user, call }
})
const instance = { scope: "instance" } as const
const chart = "flowchart TD\n  A[Début] --> B[Fin]"

layer(App, { timeout: 60_000, excludeTestServices: true })("Ai", (it) => {
  it.effect("keeps only the diagram of an answer", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(cleanMermaid(chart, "flowchart"), { mermaid: chart })
      assert.deepStrictEqual(cleanMermaid(`Voici :\n\`\`\`mermaid\n${chart}\n\`\`\`\nBonne journée`, "flowchart"), { mermaid: chart })
      assert.deepStrictEqual(cleanMermaid(`\n\n${chart}\n  click A "https://example.test"\n%%{init: {}}%%\n`, "flowchart"), { mermaid: chart })
      assert.property(cleanMermaid("sequenceDiagram\n A->>B: x", "sequence"), "mermaid")
      assert.property(cleanMermaid("stateDiagram-v2\n [*] --> a", "state"), "mermaid")
      assert.property(cleanMermaid("erDiagram\n A ||--o{ B : x", "er"), "mermaid")
      for (const [text, kind] of [["", "flowchart"], ["flowchart TD", "flowchart"], [chart, "er"], ["stateDiagram\n a --> b", "state"], ["Désolé, je ne peux pas", "sequence"]] as const) {
        assert.property(cleanMermaid(text, kind), "problem")
      }
    }))

  it.effect("seals a page: no script, no request", () =>
    Effect.sync(() => {
      const html = sealHtml("Voilà\n```html\n<!doctype html><html lang=\"fr\"><head><meta http-equiv=\"refresh\" content=\"0\"><title>a</title><script>x()</script></head><body>é</body></html>\n```")!
      assert.match(html, /^<!DOCTYPE html>\n<html lang="fr"><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'/)
      assert.notMatch(html, /script>|refresh|```/)
      assert.include(sealHtml("<html><body>x</body></html>")!, "<head><meta http-equiv=\"Content-Security-Policy\"")
      assert.isNull(sealHtml("<!DOCTYPE html><html><body>half of a page"))
      assert.isNull(sealHtml("no page"))
    }))

  it.effect("accepts a PNG only", () =>
    Effect.sync(() => {
      assert.isNotNull(pngOf(PNG))
      assert.isNotNull(pngOf(`data:image/png;base64,${PNG}`))
      for (const wrong of ["", "@@@", Buffer.from("GIF89a, and enough bytes to look like something").toString("base64"), Buffer.alloc(7 * 1024 * 1024).toString("base64")]) assert.isNull(pngOf(wrong))
    }))

  it.effect("tells public addresses from the others", () =>
    Effect.sync(() => {
      for (const ok of ["1.1.1.1", "8.8.8.8", "172.32.0.1", "2606:4700::1111"]) assert.isTrue(isPublicAddress(ok), ok)
      for (
        const no of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::",
          "::ffff:127.0.0.1", "::ffff:8.8.8.8", "fe80::1", "fd00::1", "fc00::1", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:db8::1", "ff02::1", "nope"]
      ) assert.isFalse(isPublicAddress(no), no)
      assert.isNull(refusedUrl("https://api.example.com/v1"))
      for (
        const no of ["http://api.example.com", "ftp://x", "nope", "https://127.0.0.1", "https://[::1]/", "https://2130706433/", "https://0x7f.1/", "https://[::ffff:10.0.0.1]", "https://u:p@example.com"]
      ) assert.isNotNull(refusedUrl(no), no)
    }))

  it.effect("refuses a name as soon as one of its addresses is private", () =>
    Effect.gen(function*() {
      const ask = (addresses: ReadonlyArray<string>, all: boolean) =>
        Effect.callback<unknown>((resume) =>
          publicLookup((_host, _options, done) => done(null, addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))))(
            "x.example", { all }, (error, found) => resume(Effect.succeed(error === null ? found : "refused"))
          ))
      assert.strictEqual(yield* ask(["1.1.1.1"], false), "1.1.1.1")
      assert.deepStrictEqual(yield* ask(["1.1.1.1"], true), [{ address: "1.1.1.1", family: 4 }])
      assert.strictEqual(yield* ask(["1.1.1.1", "10.0.0.1"], true), "refused")
      assert.strictEqual(yield* ask(["127.0.0.1"], false), "refused")
      assert.strictEqual(yield* ask([], false), "refused")
    }))

  it.effect("asks again once when the first line is wrong", () =>
    Effect.gen(function*() {
      const ai = yield* Ai
      const { user } = yield* person()
      const fake = yield* provider(["Bien sûr, voici votre diagramme.", `\`\`\`mermaid\n${chart}\n\`\`\``])
      yield* ai.setSettings(instance, { provider: "openai", model: "m", baseUrl: `${fake.url}/v1/`, key: KEY })
      assert.strictEqual(yield* ai.diagram(user.id, "Un début puis une fin", "flowchart"), chart)
      assert.lengthOf(fake.seen, 2)
      assert.strictEqual(fake.seen[0]!.url, "/v1/chat/completions")
      assert.strictEqual(fake.seen[0]!.headers["authorization"], `Bearer ${KEY}`)
      assert.include(JSON.stringify(fake.seen[0]!.body.messages), "Un début puis une fin")
      assert.include(JSON.stringify(fake.seen[1]!.body.messages), "The first line must be")
      const stubborn = yield* provider(["non"])
      yield* ai.setSettings(instance, { provider: "openai", model: "m", baseUrl: stubborn.url, key: KEY })
      assert.strictEqual((yield* Effect.flip(ai.diagram(user.id, "x", "er")))._tag, "Upstream")
      assert.lengthOf(stubborn.seen, 2)
    }))

  it.effect("sends the picture to an Anthropic model and seals the page", () =>
    Effect.gen(function*() {
      const ai = yield* Ai
      const { user } = yield* person()
      const fake = yield* provider(["<!DOCTYPE html><html lang=\"fr\"><head></head><body>Accueil</body></html>"])
      yield* ai.setSettings(instance, { provider: "anthropic", model: "claude-test", baseUrl: `${fake.url}/v1`, key: KEY })
      assert.include(yield* ai.code(user.id, PNG, "Accueil"), "Content-Security-Policy")
      const [sent] = fake.seen
      assert.match(sent!.url, /^\/v1\/messages/)
      assert.strictEqual(sent!.headers["x-api-key"], KEY)
      assert.strictEqual(sent!.body.max_tokens, 32_000)
      assert.include(JSON.stringify(sent!.body.messages), PNG)
      assert.strictEqual((yield* Effect.flip(ai.code(user.id, "AAAA", "")))._tag, "Invalid")
      assert.lengthOf(fake.seen, 1)
    }))

  it.effect("explains failures without repeating the provider, and follows no redirect", () =>
    Effect.gen(function*() {
      const ai = yield* Ai
      const { user } = yield* person()
      const target = yield* provider([chart])
      for (
        const [reply, words] of [
          [{ status: 401 }, "refuse la clé"], [{ status: 402 }, "crédit"], [{ status: 404 }, "modèle"], [{ status: 500 }, "en panne"],
          [{ status: 302, location: `${target.url}/v1/chat/completions` }, "Le service d'IA"]
        ] as const
      ) {
        const fake = yield* provider([reply])
        yield* ai.setSettings(instance, { provider: "openai", model: "m", baseUrl: fake.url, key: KEY })
        const error = yield* Effect.flip(ai.diagram(user.id, "x", "flowchart"))
        assert.strictEqual(error._tag, "Upstream")
        assert.include(error.message, words)
        assert.notInclude(error.message, KEY)
      }
      assert.lengthOf(target.seen, 0)
      yield* ai.setSettings(instance, { provider: "openai", model: "m", baseUrl: "http://127.0.0.1:1", key: KEY })
      assert.include((yield* Effect.flip(ai.diagram(user.id, "x", "flowchart"))).message, "injoignable")
    }))

  it.effect("prefers the key of the caller, and never connects to a private address for them", () =>
    Effect.gen(function*() {
      const ai = yield* Ai
      const sql = yield* PgClient.PgClient
      const { user } = yield* person()
      const shared = yield* provider([chart])
      yield* ai.setSettings(instance, { provider: "openai", model: "m", baseUrl: shared.url, key: KEY })
      yield* ai.diagram(user.id, "x", "flowchart")
      assert.lengthOf(shared.seen, 1)
      const mine = { scope: "mine", userId: user.id } as const
      for (const baseUrl of [shared.url, "https://localhost:1234", "https://192.168.1.1"]) {
        assert.strictEqual((yield* Effect.flip(ai.setSettings(mine, { provider: "openai", model: "m", baseUrl, key: "k" })))._tag, "Invalid", baseUrl)
      }
      // As if the name had become private after it was saved.
      yield* sql`UPDATE users SET ai = ${sql.json({ provider: "openai", model: "m", baseUrl: "https://localhost:1234", key: "k" })} WHERE id = ${user.id}`
      assert.include((yield* Effect.flip(ai.diagram(user.id, "x", "flowchart"))).message, "injoignable")
      assert.lengthOf(shared.seen, 1)
      yield* ai.setSettings(mine, { provider: "openai", model: "m", baseUrl: "", key: null })
      assert.isNull(yield* ai.settings(mine))
      yield* ai.diagram(user.id, "x", "flowchart")
      assert.lengthOf(shared.seen, 2)
      yield* ai.setSettings(instance, { provider: "openai", model: "m", baseUrl: "", key: null })
      assert.strictEqual((yield* Effect.flip(ai.diagram(user.id, "x", "flowchart"))).message, "Aucune clé d'IA n'est réglée")
    }))

  it.effect("shows settings to the right people, and the key to nobody", () =>
    Effect.gen(function*() {
      const admin = yield* person("admin")
      const editor = yield* person("edit")
      const reader = yield* person("read")
      const input = { provider: "anthropic", model: "claude-test", baseUrl: "", key: KEY }
      assert.strictEqual((yield* editor.call("/settings/instance", "PUT", input)).status, 403)
      assert.strictEqual((yield* editor.call("/settings/instance")).status, 403)
      assert.strictEqual((yield* admin.call("/settings/instance", "PUT", { ...input, key: undefined })).status, 422)
      assert.isBelow((yield* admin.call("/settings/instance", "PUT", input)).status, 300)
      // Without a key in the request, the saved one stays.
      assert.isBelow((yield* admin.call("/settings/instance", "PUT", { ...input, key: undefined, model: "other" })).status, 300)
      const shown = yield* admin.call("/settings/instance")
      assert.deepStrictEqual(shown.body, { provider: "anthropic", model: "other", baseUrl: "", hasKey: true })
      assert.isBelow((yield* editor.call("/settings/mine", "PUT", input)).status, 300)
      const mine = yield* editor.call("/settings/mine")
      assert.isTrue(mine.body.hasKey)
      assert.notInclude(mine.text + shown.text, KEY)
      assert.isNull((yield* reader.call("/settings/mine")).body)
      assert.strictEqual((yield* reader.call("/diagram", "POST", { prompt: "un client passe une commande", kind: "er" })).status, 403)
      yield* admin.call("/settings/instance", "PUT", { ...input, key: null })
      assert.isNull((yield* admin.call("/settings/instance")).body)
    }))
})
