import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { execFileSync } from "node:child_process"
import { type Browser, type Server, startServer } from "./support/server.ts"

let server: Server
let alice: Browser
const PASSWORD = "une phrase assez longue"
const post = (b: Browser, path: string, data: unknown, origin = server.base) => b.call("POST", path, data, { origin })
const me = async (b: Browser) => (await b.call("GET", "/me")).body
const invite = async (email: string, role = "edit") => {
  const made = await alice.call("POST", "/invites", { email, role })
  assert.strictEqual(made.status, 200, JSON.stringify(made.body))
  return (made.body.url as string).split("/").at(-1)!
}
const join = async (email: string, name: string, password = PASSWORD) => {
  const b = server.browser()
  const answer = await post(b, "/auth/join", { invite: await invite(email), name, password })
  assert.strictEqual(answer.status, 200, JSON.stringify(answer.body))
  return b
}

beforeAll(async () => {
  server = await startServer({ OIDC_ISSUER: "" })
  alice = server.browser()
})
afterAll(() => server?.end())

describe("accounts with a password", () => {
  it("lets exactly one person create the first account", async () => {
    assert.deepInclude((await me(alice)).instance, { setup: true, passwords: true, loginLabel: null })
    assert.strictEqual((await post(alice, "/auth/setup", { name: "Alice", email: "alice@example.com", password: "court" })).status, 422)
    assert.strictEqual((await post(alice, "/auth/setup", { name: "Alice", email: "alice@example.com", password: PASSWORD }, "https://evil.example")).status, 403)
    const crowd = await Promise.all(["alice", "bob", "chloe"].map(async (who) => {
      const b = server.browser()
      return { b, status: (await post(b, "/auth/setup", { name: who, email: `${who}@example.com`, password: PASSWORD })).status }
    }))
    assert.deepStrictEqual(crowd.map((c) => c.status).sort(), [200, 422, 422])
    alice = crowd.find((c) => c.status === 200)!.b
    assert.strictEqual((await me(alice)).user.role, "admin")
    assert.isTrue((await me(alice)).hasPassword)
    assert.isFalse((await me(server.browser())).instance.setup)
    await server.sql("UPDATE users SET email = 'alice@example.com', name = 'Alice'")
  })
  it("signs in with the right password only, and says the same for an unknown address", async () => {
    const b = server.browser()
    const wrong = await post(b, "/auth/password", { email: "alice@example.com", password: "pas la bonne", invite: null })
    const nobody = await post(b, "/auth/password", { email: "nobody@example.com", password: PASSWORD, invite: null })
    assert.strictEqual(wrong.status, 422)
    assert.deepStrictEqual(wrong.body, nobody.body)
    assert.isNull((await me(b)).user)
    assert.strictEqual((await post(b, "/auth/password", { email: " Alice@Example.com ", password: PASSWORD, invite: null })).status, 200)
    assert.strictEqual((await me(b)).user.name, "Alice")
  })
  it("never signs anybody in from another site", async () => {
    const b = server.browser()
    const answer = await post(b, "/auth/password", { email: "alice@example.com", password: PASSWORD, invite: null }, "https://evil.example")
    assert.strictEqual(answer.status, 403)
    assert.isEmpty(b.cookie())
  })
  it("creates the account an invitation promised, once, and nothing more", async () => {
    const other = await invite("eve@example.com", "admin")
    const token = await invite("eve@example.com", "read")
    const eve = server.browser()
    const ask = { invite: token, name: "Eve", password: PASSWORD, email: "alice@example.com", role: "admin" }
    assert.strictEqual((await post(eve, "/auth/join", ask)).status, 200)
    const { user } = await me(eve)
    assert.deepInclude(user, { email: "eve@example.com", role: "read" })
    assert.include([404, 422], (await post(server.browser(), "/auth/join", ask)).status)
    // The other invitation to this address was not used up by somebody who does not hold it.
    assert.strictEqual((await server.browser().call("GET", `/invitation/${other}`)).status, 200)
    assert.strictEqual((await post(server.browser(), "/auth/join", { ...ask, invite: other })).status, 422)
    assert.strictEqual((await post(server.browser(), "/auth/join", { ...ask, invite: "nope" })).status, 404)
  })
  it("changes a password with the current one, and signs the other devices out", async () => {
    const bob = await join("bob@example.com", "Bob")
    const phone = server.browser()
    await post(phone, "/auth/password", { email: "bob@example.com", password: PASSWORD, invite: null })
    assert.strictEqual((await post(bob, "/auth/change", { current: "pas la bonne", password: "une autre phrase" })).status, 422)
    assert.strictEqual((await post(server.browser(), "/auth/change", { current: PASSWORD, password: "une autre phrase" })).status, 403)
    assert.strictEqual((await post(bob, "/auth/change", { current: PASSWORD, password: "une autre phrase" })).status, 200)
    assert.strictEqual((await me(bob)).user.name, "Bob")
    assert.isNull((await me(phone)).user)
    assert.strictEqual((await post(phone, "/auth/password", { email: "bob@example.com", password: PASSWORD, invite: null })).status, 422)
  })
  it("replaces a lost password with a link from an admin, or from the command line", async () => {
    const dan = await join("dan@example.com", "Dan")
    const { id } = (await me(dan)).user
    assert.strictEqual((await dan.call("POST", `/users/${id}/password`)).status, 403)
    const made = await alice.call("POST", `/users/${id}/password`)
    const token = (made.body.url as string).split("/mot-de-passe/")[1]
    const fresh = server.browser()
    assert.strictEqual((await post(fresh, "/auth/reset", { token, password: "nouvelle phrase" })).status, 200)
    assert.strictEqual((await me(fresh)).user.name, "Dan")
    assert.isNull((await me(dan)).user)
    assert.strictEqual((await post(server.browser(), "/auth/reset", { token, password: "encore une phrase" })).status, 404)

    const printed = execFileSync("node", ["src/server/reset-password.ts", "dan@example.com"], { env: server.env, encoding: "utf8" })
    const again = /mot-de-passe\/(\S+)/.exec(printed)?.[1]
    await server.sql("UPDATE users SET reset_expires_at = now() - interval '1 second'")
    assert.strictEqual((await post(server.browser(), "/auth/reset", { token: again, password: "encore une phrase" })).status, 404)
  })
  it("stops guessing, without closing the door for the others", async () => {
    await join("gil@example.com", "Gil")
    const b = server.browser()
    const guess = (password: string) => post(b, "/auth/password", { email: "gil@example.com", password, invite: null })
    const answers = await Promise.all(Array.from({ length: 24 }, (_, i) => guess(`essai numéro ${i}`)))
    assert.strictEqual(answers.filter((a) => /Trop d'essais/.test(a.body.message)).length, 4)
    assert.match((await guess(PASSWORD)).body.message, /Trop d'essais/)
    assert.strictEqual((await post(b, "/auth/password", { email: "alice@example.com", password: PASSWORD, invite: null })).status, 200)
  })
  it("keeps a disabled person out", async () => {
    const ida = await join("ida@example.com", "Ida")
    const { id } = (await me(ida)).user
    await alice.call("PATCH", `/users/${id}`, { disabled: true })
    assert.isNull((await me(ida)).user)
    assert.match((await post(ida, "/auth/password", { email: "ida@example.com", password: PASSWORD, invite: null })).body.message, /désactivé/)
  })
  it("sends the addresses of the single sign-on to its own page", async () => {
    const go = async (path: string) => (await server.browser().fetch(path)).headers.get("location")
    assert.strictEqual(await go("/auth/login?to=/corbeille"), "/connexion?to=%2Fcorbeille")
    assert.strictEqual(await go("/auth/login?invite=abc"), "/invitation/abc")
  })
})

describe("passwords next to single sign-on", () => {
  it("are off unless asked for", async () => {
    const sso = await startServer()
    try {
      const b = sso.browser()
      assert.deepInclude((await me(b)).instance, { passwords: false, setup: false })
      assert.strictEqual((await post(b, "/auth/setup", { name: "Eve", email: "eve@example.com", password: PASSWORD }, sso.base)).status, 422)
    } finally {
      await sso.end()
    }
  })
  it("gives an account back to the person the provider vouches for", async () => {
    const both = await startServer({ PASSWORD_LOGIN: "true", OIDC_ADMIN_GROUP: "" })
    try {
      const eve = both.browser()
      await post(eve, "/auth/setup", { name: "Eve", email: "alice@example.com", password: PASSWORD }, both.base)
      assert.strictEqual((await me(eve)).user.name, "Eve")
      const real = both.browser()
      await real.signIn("alice")
      assert.strictEqual((await me(real)).user.id !== null, true)
      assert.isNull((await me(eve)).user)
      assert.strictEqual((await post(eve, "/auth/password", { email: "alice@example.com", password: PASSWORD, invite: null }, both.base)).status, 422)
      assert.strictEqual((await real.call("POST", `/users/${(await me(real)).user.id}/password`)).status, 422)
    } finally {
      await both.end()
    }
  })
})
