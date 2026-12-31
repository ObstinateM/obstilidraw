import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { request } from "node:http"
import { claims } from "./support/oidc.ts"
import { type Browser, type Server, shape, startServer } from "./support/server.ts"

let server: Server
let alice: Browser
let bob: Browser
let chloe: Browser
const idOf = async (b: Browser) => (await b.call("GET", "/me")).body.user.id as string
const make = async (b: Browser, title: string, more: Record<string, unknown> = {}) => (await b.call("POST", "/drawings", { title, ...more })).body.id as string
const ok = async (answer: Promise<{ status: number; body: unknown }>) => {
  const a = await answer
  assert.isBelow(a.status, 300, JSON.stringify(a.body))
  return a
}
const link = (over: Record<string, unknown> = {}) => ({ access: "read", guestComments: false, expiresAt: null, ...over })
const status = async (answer: Promise<{ status: number }>) => (await answer).status

beforeAll(async () => {
  server = await startServer()
  alice = server.browser()
  bob = server.browser()
  chloe = server.browser()
  await alice.signIn("alice")
  for (const [who, b, role] of [["bob", bob, "edit"], ["chloe", chloe, "read"]] as const) {
    await ok(alice.call("POST", "/invites", { email: `${who}@example.com`, role }))
    await b.signIn(who)
  }
})
afterAll(() => server?.end())

describe("signing in", () => {
  it("lets the first person in as admin and the others by invitation only", async () => {
    assert.strictEqual((await alice.call("GET", "/me")).body.user.role, "admin")
    assert.strictEqual((await bob.call("GET", "/me")).body.user.role, "edit")
    const david = server.browser()
    assert.include(await david.signIn("david"), "refus=invitation")
    assert.isNull((await david.call("GET", "/me")).body.user)
  })
  it("only sends people back to its own pages", async () => {
    for (const to of ["https://evil.example/", "//evil.example/", "/\\evil.example", "javascript:alert(1)"]) {
      const landing = await alice.signIn("alice", `/auth/login?to=${encodeURIComponent(to)}`)
      assert.strictEqual(new URL(landing, server.base).origin, server.base, to)
    }
    assert.match(await alice.signIn("alice", "/auth/login?to=/corbeille"), /\/corbeille$/)
  })
  it("refuses a callback this browser did not ask for", async () => {
    const other = server.browser()
    const response = await other.fetch("/auth/callback?code=x&state=y")
    assert.notInclude(response.headers.getSetCookie().join(), "obstilidraw_session=")
    assert.isNull((await other.call("GET", "/me")).body.user)
  })
  it("forgets a session on sign out", async () => {
    const again = server.browser()
    await again.signIn("alice")
    const cookie = again.cookie()
    await again.fetch("/auth/logout", { method: "POST" })
    const stolen = server.browser({ cookie })
    assert.isNull((await stolen.call("GET", "/me")).body.user)
  })
  it("refuses writes that come from another site", async () => {
    assert.strictEqual(await status(alice.call("POST", "/drawings", { title: "x" }, { origin: "https://evil.example" })), 403)
    assert.strictEqual(await status(alice.call("POST", "/drawings", { title: "x" }, { origin: server.base })), 200)
  })
})

describe("who sees what", () => {
  it("keeps drafts private, even from an admin", async () => {
    const id = await make(bob, "Brouillon")
    for (const b of [alice, chloe, server.browser()]) assert.include([401, 404], await status(b.call("GET", `/drawings/${id}`)))
    assert.notInclude((await alice.call("GET", "/drawings")).body.map((d: { id: string }) => d.id), id)
    assert.isEmpty((await alice.call("GET", "/search?q=Brouillon")).body)
  })
  it("applies the rights of a collection, capped by the role", async () => {
    const c = (await ok(alice.call("POST", "/collections", { name: "Produit", teamAccess: "edit" }))).body as { id: string }
    const id = await make(alice, "Commun", { collectionId: c.id })
    assert.strictEqual((await bob.call("GET", `/drawings/${id}`)).body.access, "edit")
    // Chloe is a reader of the instance.
    assert.strictEqual((await chloe.call("GET", `/drawings/${id}`)).body.access, "comment")
    assert.strictEqual(await status(chloe.call("PATCH", `/drawings/${id}`, { title: "Non" })), 403)
    assert.strictEqual(await status(bob.call("PATCH", `/collections/${c.id}`, { teamAccess: null })), 403)
    await ok(alice.call("PATCH", `/collections/${c.id}`, { teamAccess: null }))
    assert.strictEqual(await status(bob.call("GET", `/drawings/${id}`)), 404)
  })
  it("lets an editor share, but never above their own rights", async () => {
    const id = await make(alice, "Partage")
    const [a, b, c] = [await idOf(alice), await idOf(bob), await idOf(chloe)]
    await ok(alice.call("POST", `/drawings/${id}/members`, { email: "BOB@example.com", access: "edit" }))
    await ok(bob.call("PUT", `/drawings/${id}/members/${c}`, { access: "read" }))
    assert.strictEqual(await status(bob.call("PUT", `/drawings/${id}/members/${b}`, { access: "manage" })), 403)
    await ok(alice.call("PUT", `/drawings/${id}/members/${c}`, { access: "manage" }))
    assert.strictEqual(await status(bob.call("PUT", `/drawings/${id}/members/${c}`, { access: "read" })), 403)
    assert.strictEqual(await status(bob.call("DELETE", `/drawings/${id}/members/${c}`)), 403)
    assert.strictEqual(await status(bob.call("DELETE", `/drawings/${id}/members/${b}`)), 204)
    assert.strictEqual(await status(bob.call("GET", `/drawings/${id}`)), 404)
    assert.isString(a)
  })
  it("reserves the instance to admins", async () => {
    for (const path of ["/invites", "/instance", "/ai/settings/instance", "/instance/backups"]) {
      assert.include([403, 404], await status(bob.call("GET", path)), path)
    }
    assert.strictEqual(await status(bob.call("POST", "/invites", { email: "x@example.com", role: "admin" })), 403)
  })
})

describe("share links", () => {
  it("opens one drawing to anybody, for what the link allows", async () => {
    const id = await make(alice, "Public", { elements: [shape("a")] })
    const other = await make(alice, "Autre")
    const { token } = (await ok(alice.call("PUT", `/drawings/${id}/link`, link()))).body as { token: string }
    const guest = server.browser({ "x-obstilidraw-link": token })
    assert.strictEqual((await guest.call("GET", `/drawings/${id}`)).body.access, "read")
    assert.include([401, 404], await status(guest.call("GET", `/drawings/${other}`)))
    assert.strictEqual(await status(guest.call("PATCH", `/drawings/${id}/elements`, { elements: [shape("b")] })), 401)
    assert.strictEqual(await status(guest.call("POST", `/drawings/${id}/threads`, { x: 0, y: 0, elementId: null, body: "x", mentions: [], guestName: "Nadia" })), 401)
    assert.include([401, 403], await status(guest.call("PUT", `/drawings/${id}/link`, link({ access: "edit" }))))

    await ok(alice.call("PUT", `/drawings/${id}/link`, link({ access: "comment", guestComments: true })))
    const thread = (await ok(guest.call("POST", `/drawings/${id}/threads`, { x: 0, y: 0, elementId: null, body: "Bonjour", mentions: [], guestName: "Nadia" }))).body as {
      comments: Array<{ guest: boolean; author: { name: string } }>
    }
    assert.isTrue(thread.comments[0]!.guest)
    assert.include(thread.comments[0]!.author.name, "Nadia")

    await ok(alice.call("DELETE", `/drawings/${id}/link`))
    assert.include([401, 404], await status(guest.call("GET", `/drawings/${id}`)))
  })
  it("lets guests comment on a drawing they may only look at, when the switch is on", async () => {
    const id = await make(alice, "Avis")
    const { token } = (await ok(alice.call("PUT", `/drawings/${id}/link`, link({ guestComments: true })))).body as { token: string }
    const guest = server.browser({ "x-obstilidraw-link": token })
    await ok(guest.call("POST", `/drawings/${id}/threads`, { x: 0, y: 0, elementId: null, body: "Bonjour", mentions: [], guestName: "Nadia" }))
    assert.strictEqual(await status(guest.call("PATCH", `/drawings/${id}/elements`, { elements: [shape("b")] })), 401)
  })
  it("keeps the notes of the speaker from the audience", async () => {
    const id = await make(alice, "Exposé", { elements: [shape("f", { type: "frame" })] })
    await ok(alice.call("PUT", `/drawings/${id}/deck`, { slides: [{ frameId: "f", notes: "Ne pas oublier" }], followView: true, animate: true }))
    const { token } = (await ok(alice.call("PUT", `/drawings/${id}/link`, link()))).body as { token: string }
    assert.strictEqual((await alice.call("GET", `/drawings/${id}`)).body.deck.slides[0].notes, "Ne pas oublier")
    assert.notInclude(JSON.stringify((await server.browser({ "x-obstilidraw-link": token }).call("GET", `/drawings/${id}`)).body), "oublier")
  })
  it("asks for the password, and again once it changed", async () => {
    const id = await make(alice, "Secret")
    const { token } = (await ok(alice.call("PUT", `/drawings/${id}/link`, link({ password: "sesame-ouvre-toi" })))).body as { token: string }
    const guest = server.browser({ "x-obstilidraw-link": token })
    const opened = await guest.call("GET", `/links/${token}`)
    assert.deepInclude(opened.body, { locked: true, drawingId: null })
    assert.include([401, 404], await status(guest.call("GET", `/drawings/${id}`)))
    assert.strictEqual(await status(guest.call("POST", `/auth/links/${token}`, { password: "faux" })), 422)
    assert.isBelow(await status(guest.call("POST", `/auth/links/${token}`, { password: "sesame-ouvre-toi" })), 300)
    assert.strictEqual(await status(guest.call("GET", `/drawings/${id}`)), 200)
    await ok(alice.call("PUT", `/drawings/${id}/link`, link({ password: "un-autre-mot" })))
    assert.include([401, 404], await status(guest.call("GET", `/drawings/${id}`)))
    // All at once, as somebody guessing would.
    const tries = await Promise.all(Array.from({ length: 60 }, (_, i) => status(server.browser().call("POST", `/auth/links/${token}`, { password: `essai${i}` }))))
    assert.isAtMost(tries.filter((s) => s === 422).length, 20)
    assert.include(tries, 429)
    assert.strictEqual(await status(alice.call("PUT", `/drawings/${id}/link`, link({ password: "court" }))), 400)
  })
  it("expires", async () => {
    const id = await make(alice, "Court")
    const { token } = (await ok(alice.call("PUT", `/drawings/${id}/link`, link({ expiresAt: new Date(Date.now() + 86_400_000).toISOString() })))).body as { token: string }
    await server.sql(`UPDATE share_links SET expires_at = now() - interval '1 minute' WHERE token = '${token}'`)
    assert.strictEqual(await status(server.browser().call("GET", `/links/${token}`)), 404)
  })
})

describe("the edges of a link", () => {
  it("gives a member no more than the link itself", async () => {
    const c = (await ok(alice.call("POST", "/collections", { name: "Lecture", teamAccess: "read" }))).body as { id: string }
    const id = await make(alice, "Emprunté", { collectionId: c.id, elements: [shape("a")] })
    const { token } = (await ok(alice.call("PUT", `/drawings/${id}/link`, link({ access: "edit" })))).body as { token: string }
    const me = await idOf(bob)
    const via = { "x-obstilidraw-link": token }
    await ok(bob.call("PATCH", `/drawings/${id}/elements`, { elements: [shape("b")] }, via))
    const versions = (await ok(alice.call("GET", `/drawings/${id}/versions`))).body as Array<{ id: string }>
    for (const [method, path, data] of [
      ["PUT", `/drawings/${id}/members/${me}`, { access: "edit" }],
      ["PUT", `/drawings/${id}/link`, link({ access: "edit" })],
      ["GET", `/drawings/${id}/link`],
      ["DELETE", `/drawings/${id}`],
      ["POST", `/drawings/${id}/versions/${versions[0]!.id}/restore`]
    ] as const) assert.strictEqual(await status(bob.call(method, path, data, via)), 403, `${method} ${path}`)
    const reader = await make(alice, "Vu par un lien")
    const open = (await ok(alice.call("PUT", `/drawings/${reader}/link`, link()))).body as { token: string }
    assert.strictEqual(await status(bob.call("GET", `/drawings/${reader}`, undefined, { "x-obstilidraw-link": open.token })), 200)
    assert.strictEqual(await status(bob.call("GET", `/drawings/${reader}/versions`, undefined, { "x-obstilidraw-link": open.token })), 403)
  })
})

describe("API keys", () => {
  it("never do more than they say", async () => {
    const c = (await ok(alice.call("POST", "/collections", { name: "Script", teamAccess: null }))).body as { id: string }
    const inside = await make(alice, "Dedans", { collectionId: c.id })
    const outside = await make(alice, "Dehors")
    const made = await ok(alice.call("POST", "/keys", { name: "lecture", write: false, collectionId: c.id }))
    const key = JSON.stringify(made.body).match(/"(?:token|secret|key)":"([^"]+)"/)![1]!
    const script = server.browser({ authorization: `Bearer ${key}` })
    assert.strictEqual(await status(script.call("GET", `/drawings/${inside}`)), 200)
    assert.strictEqual(await status(script.call("GET", `/drawings/${outside}`)), 404)
    assert.strictEqual(await status(script.call("PATCH", `/drawings/${inside}`, { title: "Non" })), 403)
    const hidden = (await ok(alice.call("POST", "/collections", { name: "Cachée", teamAccess: null }))).body as { id: string }
    await make(alice, "Confidentiel", { collectionId: hidden.id })
    assert.isEmpty((await script.call("GET", "/search?q=confidentiel")).body)
    assert.strictEqual(await status(script.call("GET", `/search?q=confidentiel&collectionId=${hidden.id}`)), 404)
    assert.strictEqual(await status(script.call("GET", "/libraries")), 403)
    assert.strictEqual(await status(script.call("POST", "/keys", { name: "plus", write: true, collectionId: null })), 403)
    assert.strictEqual(await status(server.browser({ authorization: "Bearer faux" }).call("GET", "/drawings")), 401)
  })
})

describe("keys and settings", () => {
  it("keeps the assistant out of reach of a leaked key", async () => {
    const made = await ok(alice.call("POST", "/keys", { name: "tout", write: true, collectionId: null }))
    const key = JSON.stringify(made.body).match(/"(?:token|secret|key)":"([^"]+)"/)![1]!
    const script = server.browser({ authorization: `Bearer ${key}` })
    const settings = (more: Record<string, unknown>) => ({ provider: "openai", model: "m", baseUrl: "", ...more })
    await ok(alice.call("PUT", "/ai/settings/instance", settings({ key: "sk-secret" })))
    assert.strictEqual(await status(script.call("PUT", "/ai/settings/mine", settings({ key: "sk-other" }))), 403)
    // The stored key never follows a new address by itself, but the model may change.
    assert.strictEqual(await status(alice.call("PUT", "/ai/settings/instance", settings({ baseUrl: "https://evil.example/v1" }))), 422)
    await ok(alice.call("PUT", "/ai/settings/instance", settings({ model: "other" })))
    await ok(alice.call("PUT", "/ai/settings/instance", settings({ key: null })))
  })
  it("does not let a reading key take its owner out of a drawing", async () => {
    const id = await make(alice, "Quitter")
    await ok(alice.call("POST", `/drawings/${id}/members`, { email: "bob@example.com", access: "edit" }))
    const made = await ok(bob.call("POST", "/keys", { name: "lecture", write: false, collectionId: null }))
    const key = JSON.stringify(made.body).match(/"(?:token|secret|key)":"([^"]+)"/)![1]!
    assert.strictEqual(await status(server.browser({ authorization: `Bearer ${key}` }).call("DELETE", `/drawings/${id}/members/${await idOf(bob)}`)), 403)
  })
})

describe("limits", () => {
  const flood = (path: string, method: string, type: string, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; sent: number }>((resolve) => {
      let sent = 0
      let answer = 0
      const r = request(new URL(path, server.base), { method, headers: { "content-type": type, ...headers } }, (res) => {
        answer = res.statusCode ?? 0
        res.resume()
        r.destroy()
      })
      r.on("error", () => {})
      r.on("close", () => resolve({ status: answer, sent }))
      const chunk = Buffer.alloc(1024 * 1024, 32)
      const more = () => {
        while (!r.destroyed && sent < 200) {
          sent++
          if (!r.write(chunk)) return void r.once("drain", more)
        }
        if (!r.destroyed) r.end()
      }
      more()
    })
  it("stops reading bodies that are too large", async () => {
    const id = await make(alice, "Lourd")
    for (const [path, method, type, headers] of [
      [`/api/v1/drawings/${id}/files/x`, "PUT", "image/png", {}],
      [`/api/v1/drawings/${id}/files/x`, "PUT", "image/png", { cookie: alice.cookie() }],
      ["/auth/links/x", "POST", "application/json", {}],
      ["/api/v1/drawings", "POST", "application/json", { cookie: alice.cookie() }]
    ] as const) {
      const { sent, status } = await flood(path, method, type, headers)
      assert.isTrue(status >= 400 || status === 0, `${path} ${status}`)
      assert.isBelow(sent, 200, path)
    }
    assert.strictEqual(await status(alice.call("GET", "/me")), 200)
  })
  it("keeps an element editable whatever version somebody gave it", async () => {
    const id = await make(alice, "Verrou", { elements: [shape("a")] })
    const tab = alice.live(id)
    await tab.join()
    tab.send({ _tag: "Update", seq: 1, elements: [shape("a", { version: Number.MAX_SAFE_INTEGER })] })
    await tab.next("Ack")
    const { version } = (await alice.call("GET", `/drawings/${id}`)).body.elements[0]
    assert.isBelow(version, 10_000_000)
    tab.send({ _tag: "Update", seq: 2, elements: [shape("a", { x: 42, version: version + 1 })] })
    await tab.next("Ack")
    assert.strictEqual((await alice.call("GET", `/drawings/${id}`)).body.elements[0].x, 42)
    tab.socket.close()
  })
})

describe("the identity provider", () => {
  it("does not open an account on an address nobody checked", async () => {
    await ok(alice.call("POST", "/invites", { email: "david@example.com", role: "edit" }))
    claims.david = { email_verified: false }
    const david = server.browser()
    assert.include(await david.signIn("david"), "refus=unverified")
    // Nor does it move an account to one.
    claims.bob = { email_verified: false, email: "patron@example.com" }
    await server.browser().signIn("bob")
    assert.strictEqual((await bob.call("GET", "/me")).body.user.email, "bob@example.com")
    delete claims.bob
    delete claims.david
  })
  it("closes everything the previous holder of an address had opened", async () => {
    const before = server.browser()
    await before.signIn("chloe")
    claims.chloe = { sub: "sub-another-chloe" }
    const after = server.browser()
    await after.signIn("chloe")
    assert.isNull((await before.call("GET", "/me")).body.user)
    assert.strictEqual((await after.call("GET", "/me")).body.user.email, "chloe@example.com")
    delete claims.chloe
    chloe = server.browser()
    await chloe.signIn("chloe")
  })
  it("takes back the role a group had given", async () => {
    claims.bob = { groups: ["admins"] }
    await bob.signIn("bob")
    assert.strictEqual((await bob.call("GET", "/me")).body.user.role, "admin")
    claims.bob = { groups: [] }
    await bob.signIn("bob")
    assert.strictEqual((await bob.call("GET", "/me")).body.user.role, "read")
    // A role given by hand stays.
    await ok(alice.call("PATCH", `/users/${await idOf(bob)}`, { role: "edit" }))
    await bob.signIn("bob")
    assert.strictEqual((await bob.call("GET", "/me")).body.user.role, "edit")
    delete claims.bob
  })
})

describe("drawing together", () => {
  it("stops listening at once to a browser that does not read", async () => {
    const id = await make(alice, "Sourd")
    await ok(alice.call("POST", `/drawings/${id}/members`, { email: "bob@example.com", access: "edit" }))
    const tab = bob.live(id)
    await tab.join()
    await ok(alice.call("DELETE", `/drawings/${id}/members/${await idOf(bob)}`))
    tab.send({ _tag: "Update", seq: 1, elements: [shape("tard")] })
    assert.strictEqual(await tab.end(), 4000)
    assert.isEmpty((await alice.call("GET", `/drawings/${id}`)).body.elements)
  })
  it("carries edits to everybody and settles conflicts the same way everywhere", async () => {
    const id = await make(alice, "Direct")
    await ok(alice.call("POST", `/drawings/${id}/members`, { email: "bob@example.com", access: "edit" }))
    const a = alice.live(id)
    const hello = await a.join()
    assert.isTrue(hello.canEdit)
    const b = bob.live(id)
    await b.join()
    assert.lengthOf((await a.next("Peers")).peers, 2, "whoever was there sees the others arrive")
    a.send({ _tag: "Update", seq: 1, elements: [shape("one", { x: 1 })] })
    assert.strictEqual((await b.next("Update")).elements[0]!.x, 1)
    await a.next("Ack")
    // Same version from both sides: the lower nonce wins.
    a.send({ _tag: "Update", seq: 2, elements: [shape("one", { x: 10, version: 2, versionNonce: 9 })] })
    b.send({ _tag: "Update", seq: 1, elements: [shape("one", { x: 20, version: 2, versionNonce: 3 })] })
    await a.next("Ack")
    await b.next("Ack")
    await a.next("Saved")
    assert.strictEqual((await alice.call("GET", `/drawings/${id}`)).body.elements[0].x, 20)
    a.send({ _tag: "Pointer", pointer: { x: 5, y: 6, tool: "pointer" }, button: "up", selected: ["one"] })
    assert.deepStrictEqual((await b.next("Pointer")).pointer, { x: 5, y: 6, tool: "pointer" })
    a.socket.close()
    await b.next("Peers", (m) => m.peers.length === 1)
    b.socket.close()
  })
  it("says who is there, and on which drawing only to those who may open it", async () => {
    const id = await make(alice, "Présence")
    const seen = async (by: typeof alice) =>
      ((await ok(by.call("GET", "/presence"))).body as Array<{ name: string; drawings: Array<{ id: string }> }>).find((p) => p.name.startsWith("Alice"))
    const before = alice.live(id)
    await before.join()
    assert.deepStrictEqual((await seen(alice))?.drawings.map((d) => d.id), [id])
    assert.deepStrictEqual((await seen(bob))?.drawings, [], "a draft of Alice stays her own business")
    await ok(alice.call("POST", `/drawings/${id}/members`, { email: "bob@example.com", access: "read" }))
    // Changing the rights asks every connection to come back.
    await before.end()
    const tab = alice.live(id)
    await tab.join()
    const twice = alice.live(id)
    await twice.join()
    assert.deepStrictEqual((await seen(bob))?.drawings.map((d) => d.id), [id])
    const listed = (await bob.call("GET", "/drawings")).body.find((d: { id: string }) => d.id === id)
    assert.lengthOf(listed.live, 1, "two tabs are one person")
    assert.strictEqual((await server.browser().call("GET", "/presence")).status, 401)
    tab.socket.close()
    twice.socket.close()
  })
  it("ignores edits of people who may only look, and closes when access is taken away", async () => {
    const id = await make(alice, "Fermé", { elements: [shape("a")] })
    await ok(alice.call("POST", `/drawings/${id}/members`, { email: "bob@example.com", access: "read" }))
    const tab = bob.live(id)
    assert.isFalse((await tab.join([shape("a", { x: 99, version: 5 })])).canEdit)
    tab.send({ _tag: "Update", seq: 1, elements: [shape("intrus")] })
    await new Promise((r) => setTimeout(r, 300))
    const { elements } = (await alice.call("GET", `/drawings/${id}`)).body
    assert.deepStrictEqual(elements.map((e: { id: string; x: number }) => [e.id, e.x]), [["a", 0]])
    await ok(alice.call("DELETE", `/drawings/${id}/members/${await idOf(bob)}`))
    // First asked to come back, since rights may only have changed, then told that nothing is left.
    assert.strictEqual(await tab.end(), 4000)
    assert.strictEqual(await bob.live(id).end(), 4403)
  })
  it("refuses a connection from another site", async () => {
    const id = await make(alice, "Origine")
    assert.isNumber(await alice.live(id, {}, "https://evil.example").end())
  })
  it("sends edits made offline when the browser is back", async () => {
    const id = await make(alice, "Hors ligne", { elements: [shape("a")] })
    const tab = alice.live(id)
    const welcome = await tab.join([shape("a", { x: 7, version: 2 }), shape("b")])
    assert.deepStrictEqual(welcome.elements.map((e) => [e.id, e.x]), [["a", 7], ["b", 0]])
    await tab.next("Saved")
    tab.socket.close()
  })
  it("keeps what was drawn when the server stops, even without warning", async () => {
    const id = await make(alice, "Arrêt")
    const tab = alice.live(id)
    await tab.join()
    tab.send({ _tag: "Update", seq: 1, elements: [shape("avant")] })
    await tab.next("Ack")
    // A polite stop writes what is still in memory.
    await server.restart("SIGTERM")
    assert.strictEqual((await alice.call("GET", `/drawings/${id}`)).body.elements[0].id, "avant")
    const again = alice.live(id)
    await again.join()
    await again.next("Saved")
    again.send({ _tag: "Update", seq: 1, elements: [shape("apres")] })
    await again.next("Saved")
    await server.restart("SIGKILL")
    assert.lengthOf((await alice.call("GET", `/drawings/${id}`)).body.elements, 2)
  })
})

describe("history and trash", () => {
  it("restores an old version without losing the current one", async () => {
    const id = await make(alice, "Versions", { elements: [shape("a")] })
    await ok(alice.call("POST", `/drawings/${id}/versions`, { name: "Avant" }))
    await ok(alice.call("PATCH", `/drawings/${id}/elements`, { elements: [shape("a", { x: 50, version: 2 }), shape("b")] }))
    const named = (await alice.call("GET", `/drawings/${id}/versions`)).body.find((v: { name: string }) => v.name === "Avant")
    await ok(alice.call("POST", `/drawings/${id}/versions/${named.id}/restore`))
    const now = (await alice.call("GET", `/drawings/${id}`)).body.elements.filter((e: { isDeleted: boolean }) => !e.isDeleted)
    assert.deepStrictEqual(now.map((e: { id: string; x: number }) => [e.id, e.x]), [["a", 0]])
    const versions = (await alice.call("GET", `/drawings/${id}/versions`)).body as Array<{ id: string }>
    assert.isAtLeast(versions.length, 2)
  })
  it("keeps the order of elements sent without an index", async () => {
    const plain = (id: string, more: Record<string, unknown> = {}) => shape(id, { index: undefined, ...more })
    const id = await make(alice, "Ordre", { elements: [plain("z"), plain("a"), plain("m")] })
    const ids = async () => (await alice.call("GET", `/drawings/${id}`)).body.elements.map((e: { id: string }) => e.id)
    assert.deepStrictEqual(await ids(), ["z", "a", "m"])
    await ok(alice.call("PATCH", `/drawings/${id}/elements`, { elements: [plain("b"), plain("z", { version: 2 })] }))
    assert.deepStrictEqual(await ids(), ["z", "a", "m", "b"])
  })
  it("brings a drawing back from the trash", async () => {
    const id = await make(alice, "Jeté")
    const { token } = (await ok(alice.call("PUT", `/drawings/${id}/link`, { access: "read", guestComments: false, expiresAt: null }))).body as { token: string }
    await ok(alice.call("DELETE", `/drawings/${id}`))
    assert.notInclude((await alice.call("GET", "/drawings")).body.map((d: { id: string }) => d.id), id)
    assert.include([401, 404], await status(server.browser({ "x-obstilidraw-link": token }).call("GET", `/drawings/${id}`)))
    await ok(alice.call("POST", `/drawings/${id}/restore`))
    assert.include((await alice.call("GET", "/drawings")).body.map((d: { id: string }) => d.id), id)
  })
  it("finds text whatever the accents, in drawings and comments", async () => {
    const id = await make(alice, "Cherche", { elements: [shape("t", { type: "text", text: "Réservation d'été", originalText: "Réservation d'été" })] })
    await ok(alice.call("POST", `/drawings/${id}/threads`, { x: 0, y: 0, elementId: null, body: "Et la médiathèque ?", mentions: [] }))
    assert.deepInclude((await alice.call("GET", "/search?q=reservation")).body[0], { drawingId: id, kind: "text", elementId: "t" })
    assert.deepInclude((await alice.call("GET", "/search?q=MEDIATHEQUE")).body[0], { drawingId: id, kind: "comment" })
    assert.isEmpty((await bob.call("GET", "/search?q=reservation")).body)
  })
})

describe("files", () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
  it("keeps images with their drawing and never serves them as pages", async () => {
    const id = await make(alice, "Image")
    const put = (b: Browser, type: string, body: string | Buffer) =>
      b.fetch(`/api/v1/drawings/${id}/files/f1`, { method: "PUT", headers: { "content-type": type }, body: body as BodyInit })
    assert.isBelow((await put(alice, "image/png", png)).status, 300)
    assert.isAbove((await put(alice, "text/html", "<script>1</script>")).status, 399)
    const got = await alice.fetch(`/api/v1/drawings/${id}/files/f1`)
    assert.strictEqual(got.headers.get("content-type"), "image/png")
    assert.include(got.headers.get("content-security-policy")!, "sandbox")
    assert.isAbove((await bob.fetch(`/api/v1/drawings/${id}/files/f1`)).status, 399)
  })
  it("lets no cache on the way keep a refusal", async () => {
    const refusal = await server.browser().call("GET", `/drawings/${await make(alice, "Privé")}/thumbnail.png`)
    assert.include([401, 404], refusal.status)
    assert.include(refusal.headers.get("cache-control"), "private")
  })
  it("exports a drawing", async () => {
    const id = await make(alice, "Export", { elements: [shape("a", { strokeColor: "#1e1e1e", backgroundColor: "transparent", seed: 1 })] })
    const image = await alice.fetch(`/api/v1/drawings/${id}/export.png`)
    assert.strictEqual(image.headers.get("content-type"), "image/png")
    const file = JSON.parse(await (await alice.fetch(`/api/v1/drawings/${id}/export.excalidraw`)).text())
    assert.strictEqual(file.type, "excalidraw")
    assert.lengthOf(file.elements, 1)
  })
})
