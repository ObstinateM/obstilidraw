import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { PgClient } from "@effect/sql-pg"
import { assert, layer } from "@effect/vitest"
import { Effect, FileSystem, Layer, Redacted, Result, Schema } from "effect"
import { HttpServer } from "effect/http"
import { createServer } from "node:http"
import { AppConfig } from "../src/server/Config.ts"
import { sha256, token } from "../src/server/Crypto.ts"
import { DbLayer } from "../src/server/Db.ts"
import { Drawings } from "../src/server/Drawings.ts"
import { HttpApp } from "../src/server/Http.ts"
import { Identity, SESSION_COOKIE } from "../src/server/Identity.ts"
import { applyChanges, applyRaw, type Changes, describeElements, layered } from "../src/server/Mcp.ts"
import { Rooms } from "../src/server/Rooms.ts"
import { CurrentCaller } from "../src/shared/Api.ts"
import { Element, type Role } from "../src/shared/Domain.ts"
import { alive, boxOf } from "../src/shared/elements.ts"

const admin = process.env["TEST_DATABASE_URL"] ?? "postgres://postgres:test@localhost:55433/postgres"
const Config = Layer.effect(AppConfig, Effect.gen(function*() {
  const name = `t_mcp_${crypto.randomUUID().replaceAll("-", "")}`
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
const App = Layer.mergeAll(HttpApp({ web: false }), DbLayer, Identity.layer, Drawings.layer, Rooms.layer).pipe(Layer.provideMerge(Server), Layer.provideMerge(Config))

// The element builder

const merge = (current: ReadonlyArray<Element>, changed: ReadonlyArray<Element>) =>
  Array.from(new Map([...current, ...changed].map((e) => [e.id, e])).values())
const apply = (current: ReadonlyArray<Element>, changes: Changes, now = 1000) => {
  const { elements } = Result.getOrThrow(applyChanges(current, changes, now))
  for (const e of elements) {
    const before = current.find((c) => c.id === e.id)
    if (before !== undefined) {
      assert.strictEqual(e.version, before.version + 1, e.id)
      assert.notStrictEqual(e.versionNonce, before.versionNonce)
    }
  }
  return merge(current, elements)
}
const any = (e: Element | undefined) => e as any
const get = (all: ReadonlyArray<Element>, id: string) => any(alive(all).find((e) => e.id === id))

/** What the editor expects of any drawing. */
const check = (all: ReadonlyArray<Element>) => {
  const live = alive(all)
  const byId = new Map(live.map((e) => [e.id, any(e)]))
  assert.strictEqual(new Set(all.map((e) => e.id)).size, all.length)
  assert.strictEqual(new Set(live.map((e) => e["index"])).size, live.length)
  for (const e of live.map(any)) {
    Schema.decodeUnknownSync(Element)(e)
    for (const field of ["x", "y", "width", "height", "seed", "version", "versionNonce", "updated", "opacity", "strokeWidth"]) assert.isTrue(Number.isFinite(e[field]), `${e.id}.${field}`)
    assert.match(e.index, /^[a-z][0-9A-Za-z]+$/)
    for (const b of e.boundElements ?? []) {
      const other = byId.get(b.id)
      assert.isDefined(other, `${e.id} holds ${b.id}`)
      assert.strictEqual(other.type, b.type)
      assert.isTrue(b.type === "text" ? other.containerId === e.id : [other.startBinding?.elementId, other.endBinding?.elementId].includes(e.id))
    }
    if (e.type === "text") {
      assert.strictEqual(e.fontFamily, 5)
      assert.strictEqual(e.lineHeight, 1.25)
      if (e.containerId !== null) {
        const owner = byId.get(e.containerId)
        assert.isTrue(owner.boundElements.some((b: { id: string }) => b.id === e.id))
        assert.isTrue(e.index > owner.index, "a label is drawn above its shape")
        if (owner.type !== "arrow") {
          assert.closeTo(e.x + e.width / 2, owner.x + owner.width / 2, 0.01)
          assert.isAtMost(e.width, owner.width)
          assert.isAtMost(e.height, owner.height)
        }
      }
    }
    if (e.type === "arrow") {
      assert.deepStrictEqual(e.points[0], [0, 0])
      for (const binding of [e.startBinding, e.endBinding]) {
        if (binding !== null) assert.isTrue(byId.get(binding.elementId).boundElements.some((b: { id: string }) => b.id === e.id))
      }
    }
  }
}
const ends = (e: any) => [[e.x, e.y], [e.x + e.points.at(-1)[0], e.y + e.points.at(-1)[1]]] as const
const near = (point: readonly [number, number], shape: Element) => {
  const b = boxOf(shape)
  return point[0] >= b.x - 6 && point[0] <= b.x + b.width + 6 && point[1] >= b.y - 6 && point[1] <= b.y + b.height + 6
}

const sample: Changes = {
  nodes: [
    { id: "start", label: "Début", shape: "ellipse", color: "green" },
    { id: "ask", label: "Le client a-t-il déjà un compte chez nous, ou faut-il lui en créer un ?", shape: "diamond", color: "yellow" },
    { id: "make", label: "Créer le compte" },
    { id: "end", label: "Fin", shape: "ellipse" },
    { id: "alone" }
  ],
  edges: [
    { from: "start", to: "ask" }, { from: "ask", to: "make", label: "non" }, { from: "ask", to: "end", label: "oui" }, { from: "make", to: "end" },
    { from: "end", to: "start", dashed: true }, { from: "make", to: "make" }
  ],
  texts: [{ text: "Une note\nsur deux lignes" }]
}

// The server

const json = "application/json, text/event-stream"
const connect = Effect.fnUntraced(function*(role: Role, write: boolean, scope?: "own") {
  const identity = yield* Identity
  const sql = yield* PgClient.PgClient
  const user = yield* identity.createUser({ subject: null, email: `${crypto.randomUUID()}@example.test`, name: "Test", role })
  const as = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.provideService(effect, CurrentCaller, { user, key: null, link: null })
  const [personal] = yield* sql<{ id: string }>`SELECT id FROM collections WHERE personal_of = ${user.id}`
  const secret = `obd_${token(30)}`
  yield* sql`INSERT INTO api_keys (id, user_id, name, prefix, key_hash, write, collection_id)
    VALUES (${crypto.randomUUID()}, ${user.id}, 'test', ${secret.slice(0, 8)}, ${sha256(secret)}, ${write}, ${scope === "own" ? personal!.id : null})`
  const base = HttpServer.formatAddress((yield* HttpServer.HttpServer).address).replace(/\/$/, "")
  const post = (body: unknown, headers: Record<string, string>) =>
    Effect.promise(() => fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: json, ...headers }, body: JSON.stringify(body) }))
  const auth = { authorization: `Bearer ${secret}` }
  const parse = (response: Response) =>
    Effect.promise(async () => {
      const text = await response.text()
      const data = text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join("")
      return JSON.parse(data === "" ? text : data) as any
    })
  const hello = yield* post({
    jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } }
  }, auth)
  const session = hello.headers.get("mcp-session-id")
  const headers = { ...auth, "mcp-protocol-version": "2025-06-18", ...(session === null ? {} : { "mcp-session-id": session }) }
  assert.strictEqual((yield* parse(hello)).result.protocolVersion, "2025-06-18")
  yield* post({ jsonrpc: "2.0", method: "notifications/initialized" }, headers)
  let id = 1
  const request = (method: string, params: unknown) => Effect.flatMap(post({ jsonrpc: "2.0", id: ++id, method, params }, headers), parse)
  const tool = Effect.fnUntraced(function*(name: string, args: unknown = {}) {
    const { error, result } = yield* request("tools/call", { name, arguments: args })
    assert.isUndefined(error, JSON.stringify(error))
    return { failed: result.isError === true, content: result.content, value: result.structuredContent, text: result.content[0]?.text as string | undefined }
  })
  return { user, as, post, auth, headers, request, tool, personal: personal!.id }
})

layer(App, { timeout: 60_000, excludeTestServices: true })("Mcp", (it) => {
  it.effect("builds complete elements whose references all resolve", () =>
    Effect.sync(() => {
      const all = apply([], sample)
      check(all)
      const indexes = all.map((e) => String(e["index"]))
      assert.deepStrictEqual(indexes, indexes.toSorted())
      const ask = get(all, "ask")
      const label = get(all, "ask-label")
      assert.isAbove(label.text.split("\n").length, 1, "long labels are wrapped")
      assert.strictEqual(label.originalText, sample.nodes![1]!.label)
      assert.isAtMost(label.width, ask.width / 2)
      const arrow = get(all, "start-to-ask")
      const [from, to] = ends(arrow)
      assert.isTrue(near(from, get(all, "start")) && near(to, ask))
      assert.isBelow(get(all, "start").y, ask.y)
      const nodes = sample.nodes!.map((n) => boxOf(get(all, n.id)))
      for (const [i, a] of nodes.entries()) {
        for (const b of nodes.slice(i + 1)) {
          assert.isTrue(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, "nodes do not overlap")
        }
      }
    }))

  it.effect("leads long arrows round the nodes they skip", () =>
    Effect.sync(() => {
      for (const direction of ["down", "right"] as const) {
        const all = apply([], { ...sample, direction })
        for (const arrow of alive(all).filter((e) => e.type === "arrow").map(any)) {
          const points = arrow.points.map((p: [number, number]) => [arrow.x + p[0], arrow.y + p[1]])
          for (const node of sample.nodes!.filter((n) => ![arrow.startBinding.elementId, arrow.endBinding.elementId].includes(n.id))) {
            const box = boxOf(get(all, node.id))
            for (let i = 1; i < points.length; i++) {
              for (let t = 0; t <= 1; t += 0.05) {
                const [x, y] = [0, 1].map((k) => points[i - 1][k] + (points[i][k] - points[i - 1][k]) * t) as [number, number]
                assert.isFalse(x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height, `${arrow.id} crosses ${node.id} going ${direction}`)
              }
            }
          }
        }
      }
    }))

  it.effect("lays out loops and long chains", () =>
    Effect.sync(() => {
      const ids = Array.from({ length: 500 }, (_, i) => `n${i}`)
      const sizes = new Map(ids.map((id) => [id, { width: 100, height: 50 }]))
      const { spots } = layered(sizes, ids.map((id, i) => [id, ids[(i + 1) % ids.length]!] as const), "right")
      assert.strictEqual(new Set(Array.from(spots.values(), ([x]) => x)).size, 500)
    }))

  it.effect("changes only what is asked, and keeps everything attached", () =>
    Effect.sync(() => {
      const first = apply([], sample)
      const before = get(first, "make")
      const moved = apply(first, { nodes: [{ id: "make", x: 2000, y: 50, label: "Ouvrir un compte" }] }, 2000)
      check(moved)
      const make = get(moved, "make")
      assert.strictEqual(make.backgroundColor, before.backgroundColor)
      assert.strictEqual(get(moved, "make-label").originalText, "Ouvrir un compte")
      assert.isTrue(near(ends(get(moved, "ask-to-make"))[1], make))
      assert.strictEqual(get(moved, "start").version, 1, "nothing else changes")

      const added = apply(moved, { nodes: [{ id: "log", label: "Journal" }], edges: [{ from: "end", to: "log" }, { from: "start", to: "end" }, { id: "ask-to-end", label: "déjà" }] }, 3000)
      check(added)
      assert.isAbove(get(added, "log").y, Math.max(...alive(moved).map((e) => boxOf(e).y + boxOf(e).height)))
      assert.strictEqual(get(added, "ask-to-end-label").originalText, "déjà")
      assert.lengthOf(get(added, "start-to-end").points, 3, "goes round the arrow in the other direction")

      const rewired = apply(added, { edges: [{ id: "ask-to-end", to: "log" }] }, 4000)
      check(rewired)
      assert.isFalse(get(rewired, "end").boundElements.some((b: { id: string }) => b.id === "ask-to-end"))

      const removed = apply(rewired, { remove: ["ask"] }, 5000)
      check(removed)
      for (const id of ["ask", "ask-label", "start-to-ask", "ask-to-make", "ask-to-make-label", "ask-to-end"]) assert.isUndefined(get(removed, id), id)
      // An id used by a deleted element can be used again, above the old version.
      const again = applyChanges(removed, { nodes: [{ id: "ask", label: "Retour" }] }, 6000)
      const back = merge(removed, Result.getOrThrow(again).elements)
      check(back)
      assert.isAbove(get(back, "ask").version, removed.find((e) => e.id === "ask")!.version)
    }))

  it.effect("says what is wrong", () =>
    Effect.sync(() => {
      const all = apply([], sample)
      const bad: ReadonlyArray<Changes> = [
        { edges: [{ from: "start", to: "nobody" }] }, { edges: [{ from: "start" }] }, { remove: ["nobody"] }, { nodes: [{ id: "a b" }] }, { nodes: [{ id: "x", x: 1 }] },
        { nodes: [{ id: "x" }, { id: "x" }] }, { nodes: [{ id: "start-to-ask" }] }, { nodes: [{ id: "ask-label" }] }, { texts: [{ id: "ask", text: "x" }] }
      ]
      for (const changes of bad) assert.isTrue(Result.isFailure(applyChanges(all, changes, 1)), JSON.stringify(changes))
      assert.isTrue(Result.isFailure(applyRaw(all, [{ type: "script", x: 0, y: 0 }], 1)))
      assert.isTrue(Result.isFailure(applyRaw(all, [{ type: "arrow", x: 0, y: 0 }], 1)))
      const patched = Result.getOrThrow(applyRaw(all, [{ id: "start", strokeColor: "#ff0000", version: 1 }, { type: "rectangle", x: 0, y: 0, width: 5, height: 5 }], 1))
      check(merge(all, patched))
      assert.strictEqual(any(patched[0]).strokeColor, "#ff0000")
      assert.strictEqual(patched[0]!.version, 2)
    }))

  it.effect("tells a drawing in few words", () =>
    Effect.sync(() => {
      const told = describeElements(apply([], sample))
      const arrow = told.find((e) => e.id === "ask-to-make")
      assert.deepInclude(arrow, { type: "arrow", text: "non", to: { id: "make", label: "Créer le compte" } })
      assert.isUndefined(told.find((e) => e.id === "ask-label"))
      assert.strictEqual(told.find((e) => e.type === "text")?.text, "Une note\nsur deux lignes")
    }))

  it.effect("opens to keys only", () =>
    Effect.gen(function*() {
      const a = yield* connect("member", true)
      const cookie = `${SESSION_COOKIE}=${yield* (yield* Identity).openSession(a.user.id)}`
      const list = { jsonrpc: "2.0", id: 9, method: "tools/list", params: {} }
      const { authorization: _, ...open } = a.headers
      for (const headers of [open, { ...open, cookie }, { ...open, authorization: "Bearer obd_unknown", cookie }, { ...open, authorization: "Basic abc", cookie }]) {
        const response = yield* a.post(list, headers)
        assert.strictEqual(response.status, 401)
        assert.match(response.headers.get("www-authenticate") ?? "", /^Bearer/)
      }
      const { result } = yield* a.request("tools/list", {})
      assert.sameMembers(result.tools.map((t: { name: string }) => t.name), [
        "list_collections", "list_drawings", "search_drawings", "read_drawing", "capture_drawing", "create_drawing", "update_drawing", "rename_drawing", "trash_drawing"
      ])
      assert.isTrue(result.tools.find((t: { name: string }) => t.name === "read_drawing").annotations.readOnlyHint)
    }))

  it.effect("draws, reads, changes, shows and throws away", () =>
    Effect.gen(function*() {
      const a = yield* connect("member", true)
      const made = yield* a.tool("create_drawing", { title: "Parcours", ...sample })
      assert.isFalse(made.failed, made.text)
      const { edges, id, url } = made.value
      assert.strictEqual(url, `http://localhost:3000/d/${id}`)
      assert.lengthOf(edges, 6)
      const read = yield* a.tool("read_drawing", { drawingId: id })
      assert.deepInclude(read.value, { title: "Parcours", truncated: false, total: 12 })
      const changed = yield* a.tool("update_drawing", { drawingId: id, nodes: [{ id: "make", label: "Modifié" }], remove: ["alone"] })
      assert.isFalse(changed.failed, changed.text)
      const { elements } = yield* a.as((yield* Drawings).get(id))
      check(elements)
      assert.strictEqual(get(elements, "make-label").originalText, "Modifié")
      assert.strictEqual((yield* a.tool("search_drawings", { query: "modifie" })).value.hits[0].drawingId, id)
      const [picture] = (yield* a.tool("capture_drawing", { drawingId: id, width: 400 })).content
      assert.strictEqual(picture.mimeType, "image/png")
      const png = Buffer.from(picture.data, "base64")
      assert.strictEqual(png.subarray(1, 4).toString(), "PNG")
      assert.isAtMost(png.readUInt32BE(16), 400)
      assert.strictEqual((yield* a.tool("rename_drawing", { drawingId: id, title: "Autre nom" })).value.title, "Autre nom")
      assert.strictEqual((yield* a.tool("list_drawings")).value.drawings[0].title, "Autre nom")
      assert.isFalse((yield* a.tool("trash_drawing", { drawingId: id })).failed)
      assert.strictEqual((yield* a.tool("list_drawings")).value.total, 0)
      const wrong = yield* a.tool("update_drawing", { drawingId: id, remove: ["nobody"] })
      assert.isTrue(wrong.failed)
      assert.include(wrong.text, "nobody")
    }))

  it.effect("keeps a key inside its limits", () =>
    Effect.gen(function*() {
      const drawings = yield* Drawings
      const sql = yield* PgClient.PgClient
      const reader = yield* connect("member", false)
      const scoped = yield* connect("member", true, "own")
      const stranger = yield* connect("member", true)
      const team = crypto.randomUUID()
      yield* sql`INSERT INTO collections (id, name, workspace_id) VALUES (${team}, 'Commun', ${stranger.user.id})`
      yield* sql`INSERT INTO workspace_members (workspace_id, user_id, access) VALUES (${stranger.user.id}, ${reader.user.id}, 'edit'), (${stranger.user.id}, ${scoped.user.id}, 'edit')`
      const mine = yield* reader.as(drawings.create({ title: "À lire" }))
      const shared = yield* reader.as(drawings.create({ title: "Commun", collectionId: team }))

      assert.isFalse((yield* reader.tool("read_drawing", { drawingId: mine.id })).failed)
      for (
        const [name, args] of [
          ["create_drawing", { title: "x" }], ["update_drawing", { drawingId: mine.id, texts: [{ text: "x" }] }],
          ["rename_drawing", { drawingId: mine.id, title: "x" }], ["trash_drawing", { drawingId: mine.id }]
        ] as const
      ) assert.isTrue((yield* reader.tool(name, args)).failed, name)

      assert.isTrue((yield* stranger.tool("read_drawing", { drawingId: mine.id })).failed)
      assert.isTrue((yield* stranger.tool("capture_drawing", { drawingId: mine.id })).failed)
      assert.isFalse((yield* stranger.tool("update_drawing", { drawingId: shared.id, texts: [{ text: "Bonjour" }] })).failed)

      assert.deepStrictEqual((yield* scoped.tool("list_collections")).value.collections.map((c: { id: string }) => c.id), [scoped.personal])
      assert.isTrue((yield* scoped.tool("read_drawing", { drawingId: shared.id })).failed)
      assert.isTrue((yield* scoped.tool("create_drawing", { title: "x", collectionId: team })).failed)
      assert.isFalse((yield* scoped.tool("create_drawing", { title: "x" })).failed)

      // The rights follow the key of each request, not the one that opened the session.
      const stolen = yield* stranger.post(
        { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "read_drawing", arguments: { drawingId: mine.id } } },
        { ...reader.headers, ...stranger.auth }
      )
      const answer = yield* Effect.promise(() => stolen.text())
      assert.notInclude(answer, "À lire")
    }))
})
