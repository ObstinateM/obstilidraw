import { afterAll, assert, beforeAll, describe, it } from "vitest"
import { type Browser, type Server, startServer } from "./support/server.ts"

let server: Server
let alice: Browser
let bob: Browser
let chloe: Browser
const ids: Record<string, string> = {}
const status = async (answer: Promise<{ status: number }>) => (await answer).status
const ok = async (answer: Promise<{ status: number; body: any }>) => {
  const a = await answer
  assert.isBelow(a.status, 300, JSON.stringify(a.body))
  return a.body
}
const make = async (b: Browser, title: string, more: Record<string, unknown> = {}): Promise<string> => (await ok(b.call("POST", "/drawings", { title, ...more }))).id
const titles = async (b: Browser, query = "") => ((await ok(b.call("GET", `/drawings${query}`))) as Array<{ title: string }>).map((d) => d.title)
const names = async (b: Browser, path: string) => ((await ok(b.call("GET", path))) as Array<{ name: string }>).map((p) => p.name.split(" ")[0]).sort()
const invite = (b: Browser, owner: string, email: string, access = "edit") => b.call("POST", `/workspaces/${ids[owner]}/members`, { email, access })

beforeAll(async () => {
  server = await startServer()
  alice = server.browser()
  bob = server.browser()
  chloe = server.browser()
  await alice.signIn("alice")
  for (const [who, b] of [["bob", bob], ["chloe", chloe]] as const) {
    await ok(alice.call("POST", "/invites", { email: `${who}@example.com`, role: "member" }))
    await b.signIn(who)
  }
  for (const [who, b] of [["alice", alice], ["bob", bob], ["chloe", chloe]] as const) ids[who] = (await ok(b.call("GET", "/me"))).user.id
})
afterAll(() => server?.end())

describe("a workspace for each person", () => {
  it("starts closed, to the admin too", async () => {
    const plan = await ok(bob.call("POST", "/collections", { name: "Plans" }))
    assert.deepInclude(plan, { name: "Plans", personal: false, access: "manage", members: 1 })
    const id = await make(bob, "Cuisine", { collectionId: plan.id })
    for (const b of [alice, chloe]) {
      assert.strictEqual(await status(b.call("GET", `/drawings/${id}`)), 404)
      assert.strictEqual(await status(b.call("GET", `/drawings?collectionId=${plan.id}`)), 404)
      assert.strictEqual(await status(b.call("GET", `/workspaces/${ids["bob"]}/members`)), 404)
      assert.strictEqual(await status(b.call("POST", "/collections", { name: "Intrus", workspaceId: ids["bob"] })), 404)
      assert.isEmpty(await titles(b))
    }
    // Being on the same instance is not a reason to be named.
    assert.deepStrictEqual(await names(bob, "/people"), ["Bob"])
    assert.deepStrictEqual(await names(alice, "/presence"), ["Alice"])
  })

  it("opens as a whole, drafts included, for what the invitation says", async () => {
    const draft = await make(bob, "Brouillon de Bob")
    assert.isNull((await ok(invite(bob, "bob", "Chloe@example.com", "comment"))).invite)
    assert.sameMembers(await titles(chloe), ["Cuisine", "Brouillon de Bob"])
    const seen = await ok(chloe.call("GET", `/drawings/${draft}`))
    assert.deepInclude(seen, { access: "comment", workspaceAccess: "comment" })
    assert.deepInclude(seen.workspace, { id: ids["bob"], personal: true })
    assert.strictEqual(await status(chloe.call("PATCH", `/drawings/${draft}`, { title: "Non" })), 403)
    assert.strictEqual(await status(chloe.call("DELETE", `/drawings/${draft}`)), 403)
    assert.deepStrictEqual(await names(chloe, "/people"), ["Bob", "Chloé"])

    await ok(bob.call("PUT", `/workspaces/${ids["bob"]}/members/${ids["chloe"]}`, { access: "edit" }))
    await ok(chloe.call("PATCH", `/drawings/${draft}`, { title: "Repris par Chloé" }))
    const made = await ok(chloe.call("POST", "/collections", { name: "Idées", workspaceId: ids["bob"] }))
    assert.strictEqual(made.workspace.id, ids["bob"])
    await make(chloe, "Terrasse", { collectionId: made.id })
    assert.include(await titles(bob), "Terrasse")
    // Alice, who runs the instance, still sees nothing.
    assert.isEmpty(await titles(alice))
  })

  it("lets only its owner say who comes in", async () => {
    assert.strictEqual(await status(invite(chloe, "bob", "alice@example.com")), 403)
    assert.strictEqual(await status(alice.call("PUT", `/workspaces/${ids["bob"]}/members/${ids["alice"]}`, { access: "edit" })), 404)
    assert.strictEqual(await status(invite(bob, "bob", "bob@example.com")), 422)
    const { secret } = await ok(bob.call("POST", "/keys", { name: "script", write: true, collectionId: null }))
    const script = server.browser({ authorization: `Bearer ${secret}` })
    assert.strictEqual(await status(invite(script, "bob", "alice@example.com")), 403)
    assert.strictEqual(await status(script.call("GET", "/invites")), 403)
  })

  it("gives a drawing to another workspace only by its owner, and erases only at home", async () => {
    const [theirs, mine] = [(await ok(bob.call("GET", "/me"))).personalCollectionId, (await ok(chloe.call("GET", "/me"))).personalCollectionId]
    const id = await make(bob, "Disputé")
    assert.strictEqual(await status(chloe.call("PATCH", `/drawings/${id}`, { collectionId: mine })), 403)
    await ok(chloe.call("DELETE", `/drawings/${id}`))
    assert.strictEqual(await status(chloe.call("DELETE", `/drawings/${id}/forever`)), 403)
    assert.strictEqual((await ok(chloe.call("DELETE", "/trash"))).deleted, 0)
    assert.include(await titles(bob, "?trash=1"), "Disputé")

    const gift = await make(chloe, "Cadeau", { collectionId: mine })
    await ok(chloe.call("PATCH", `/drawings/${gift}`, { collectionId: theirs }))
    assert.strictEqual((await ok(bob.call("GET", `/drawings/${gift}`))).access, "manage")
  })

  it("can be left, and closed again", async () => {
    const tab = chloe.live(await make(bob, "Ouvert"))
    await tab.join()
    await ok(chloe.call("DELETE", `/workspaces/${ids["bob"]}/members/${ids["chloe"]}`))
    assert.strictEqual(await tab.end(), 4000)
    assert.isEmpty(await titles(chloe))
    await ok(invite(bob, "bob", "chloe@example.com"))
    assert.isNotEmpty(await titles(chloe))
    await ok(bob.call("DELETE", `/workspaces/${ids["bob"]}/members/${ids["chloe"]}`))
    assert.isEmpty(await titles(chloe))
  })
})

describe("one drawing for somebody", () => {
  it("shows that drawing and nothing around it", async () => {
    const id = await make(bob, "Façade")
    await ok(bob.call("POST", `/drawings/${id}/members`, { email: "chloe@example.com", access: "edit" }))
    assert.deepStrictEqual(await titles(chloe), ["Façade"])
    const [seen] = await ok(chloe.call("GET", "/drawings"))
    assert.deepInclude(seen, { access: "edit", workspaceAccess: null })
    assert.lengthOf(await ok(chloe.call("GET", "/collections")), 1)
    // Editing is not owning: it cannot be thrown away from here.
    assert.strictEqual(await status(chloe.call("DELETE", `/drawings/${id}`)), 403)
    const people = (await ok(chloe.call("GET", `/drawings/${id}/members`))) as Array<{ user: { id: string }; access: string; inherited: boolean }>
    assert.deepStrictEqual(people.map((m) => [m.user.id, m.access, m.inherited]), [[ids["bob"], "manage", true], [ids["chloe"], "edit", false]])
    // Only people who can open the drawing are told they were mentioned.
    await ok(bob.call("POST", `/drawings/${id}/threads`, { x: 0, y: 0, elementId: null, body: "@Alice @Chloé", mentions: [ids["alice"], ids["chloe"]] }))
    assert.strictEqual((await server.sql("SELECT user_id FROM mentions")).rows.map((r) => r.user_id).join(), ids["chloe"])
    await ok(chloe.call("DELETE", `/drawings/${id}/members/${ids["chloe"]}`))
    assert.isEmpty(await titles(chloe))
  })
})

describe("people without an account", () => {
  it("come in with the link anybody may send, and get a workspace of their own", async () => {
    const { invite: sent } = await ok(invite(bob, "bob", "david@example.com", "read"))
    const again = (await ok(invite(bob, "bob", "david@example.com", "edit"))).invite
    assert.strictEqual(await status(server.browser().call("GET", `/invitation/${sent.url.split("/").at(-1)}`)), 404, "the second link replaces the first")
    const token = again.url.split("/").at(-1)
    assert.deepInclude(await ok(server.browser().call("GET", `/invitation/${token}`)), { kind: "workspace", access: "edit", email: "david@example.com" })
    // The person who sent it sees it, nobody else does, the admin included.
    assert.lengthOf(await ok(bob.call("GET", "/invites")), 1)
    for (const b of [alice, chloe]) {
      assert.isEmpty(await ok(b.call("GET", "/invites")))
      assert.strictEqual(await status(b.call("POST", `/invites/${again.id}/renew`)), 404)
      await b.call("DELETE", `/invites/${again.id}`)
    }
    const david = server.browser()
    assert.match(await david.signIn("david", `/auth/login?invite=${token}`), /\/c\//)
    const me = await ok(david.call("GET", "/me"))
    assert.strictEqual(me.user.role, "member")
    assert.include(await titles(david), "Cuisine")
    await make(david, "Chez David")
    assert.notInclude(await titles(bob), "Chez David")
    assert.isEmpty(await ok(bob.call("GET", "/invites")))
  })
  it("never become admins by the hand of a member", async () => {
    assert.strictEqual(await status(bob.call("POST", "/invites", { email: "x@example.com", role: "admin" })), 403)
    await ok(alice.call("PATCH", `/users/${ids["bob"]}`, { role: "admin" }))
    const made = await ok(bob.call("POST", "/invites", { email: "x@example.com", role: "admin" }))
    await ok(alice.call("PATCH", `/users/${ids["bob"]}`, { role: "member" }))
    assert.strictEqual(await status(server.browser().call("GET", `/invitation/${made.url.split("/").at(-1)}`)), 404)
  })
})

describe("a workspace made to be shared", () => {
  const at = (id: string, path = "") => `/workspaces/${id}${path}`
  let id: string
  let first: string

  it("has a name, a first collection, and nothing of the one who made it", async () => {
    const made = await ok(bob.call("POST", "/workspaces", { name: "Atelier" }))
    assert.deepInclude(made, { name: "Atelier", personal: false, access: "manage", members: 1 })
    id = made.id
    const inside = ((await ok(bob.call("GET", "/collections"))) as Array<{ id: string; name: string; workspace: { id: string } }>).filter((c) => c.workspace.id === id)
    assert.deepStrictEqual(inside.map((c) => c.name), ["General"])
    first = inside[0]!.id
    assert.strictEqual(await status(alice.call("GET", at(id, "/members"))), 404)
    await ok(bob.call("POST", at(id, "/members"), { email: "chloe@example.com", access: "edit" }))
    await make(bob, "Établi", { collectionId: first })
    assert.include(await titles(chloe), "Établi")
    assert.notInclude(await titles(chloe), "Cuisine")
    assert.deepStrictEqual(((await ok(chloe.call("GET", "/workspaces"))) as Array<{ id: string }>).map((w) => w.id), [ids["chloe"], id])
  })

  it("may be managed by several people, and always by one", async () => {
    assert.strictEqual(await status(chloe.call("PATCH", at(id), { name: "Non" })), 403)
    assert.strictEqual(await status(chloe.call("PUT", at(id, `/members/${ids["chloe"]}`), { access: "manage" })), 403)
    assert.strictEqual(await status(bob.call("DELETE", at(id, `/members/${ids["bob"]}`))), 422)
    assert.strictEqual(await status(bob.call("PUT", at(id, `/members/${ids["bob"]}`), { access: "read" })), 422)
    await ok(bob.call("PUT", at(id, `/members/${ids["chloe"]}`), { access: "manage" }))
    await ok(chloe.call("PATCH", at(id), { name: "Grand atelier" }))
    // Both see and hold what the other sent.
    const sent = (await ok(bob.call("POST", at(id, "/members"), { email: "emma@example.com", access: "read" }))).invite
    assert.deepInclude(await ok(server.browser().call("GET", `/invitation/${sent.url.split("/").at(-1)}`)), { kind: "workspace", target: "Grand atelier" })
    assert.strictEqual((await ok(chloe.call("GET", "/invites")))[0].id, sent.id)

    // Two managers leaving together: one of them stays.
    const left = await Promise.all([[bob, "bob"], [chloe, "chloe"]].map(([b, who]) => status((b as Browser).call("DELETE", at(id, `/members/${ids[who as string]}`)))))
    assert.deepStrictEqual(left.toSorted(), [204, 422])
    const [stays, gone, name] = left[0] === 422 ? [bob, chloe, "chloe"] as const : [chloe, bob, "bob"] as const
    assert.strictEqual(await status(gone.call("GET", at(id, "/members"))), 404)
    await ok(stays.call("POST", at(id, "/members"), { email: `${name}@example.com`, access: "edit" }))
    await ok(stays.call("PUT", at(id, `/members/${ids["bob"]}`), { access: "manage" }))
    await ok(bob.call("PUT", at(id, `/members/${ids["chloe"]}`), { access: "edit" }))
  })

  it("gives its drawings away only by the hand of who manages it", async () => {
    const [mine, theirs] = [(await ok(bob.call("GET", "/me"))).personalCollectionId, (await ok(chloe.call("GET", "/me"))).personalCollectionId]
    const drawing = await make(chloe, "Commun", { collectionId: first })
    assert.strictEqual(await status(chloe.call("PATCH", `/drawings/${drawing}`, { collectionId: theirs })), 403)
    await ok(bob.call("PATCH", `/drawings/${drawing}`, { collectionId: mine }))
    assert.notInclude(await titles(chloe), "Commun")
  })

  it("shares shapes, which leave with their owner", async () => {
    const shapes = (await ok(chloe.call("POST", "/libraries", { name: "Outils", items: [] }))).id
    const seen = async () => ((await ok(bob.call("GET", "/libraries"))) as Array<{ id: string; access: string }>).find((l) => l.id === shapes)?.access
    assert.isUndefined(await seen())
    assert.strictEqual(await status(chloe.call("PATCH", `/libraries/${shapes}`, { workspaceId: ids["alice"] })), 404)
    await ok(chloe.call("PATCH", `/libraries/${shapes}`, { workspaceId: id }))
    assert.strictEqual(await seen(), "edit")
    assert.strictEqual(await status(bob.call("DELETE", `/libraries/${shapes}`)), 403)
    await ok(chloe.call("DELETE", at(id, `/members/${ids["chloe"]}`)))
    assert.isUndefined(await seen())
    assert.isNull((await ok(chloe.call("GET", "/libraries")))[0].workspace)
    await ok(chloe.call("DELETE", `/libraries/${shapes}`))
  })

  it("goes away once empty, and a personal one never does", async () => {
    assert.strictEqual(await status(bob.call("DELETE", at(id))), 422)
    for (const d of (await ok(bob.call("GET", `/drawings?collectionId=${first}`))) as Array<{ id: string }>) {
      await ok(bob.call("DELETE", `/drawings/${d.id}`))
      await ok(bob.call("DELETE", `/drawings/${d.id}/forever`))
    }
    await ok(bob.call("DELETE", at(id)))
    assert.strictEqual(await status(bob.call("GET", at(id, "/members"))), 404)
    const own = at(ids["bob"]!)
    assert.strictEqual(await status(bob.call("DELETE", own)), 422)
    assert.strictEqual(await status(bob.call("PATCH", own, { name: "Autre" })), 422)
    assert.strictEqual(await status(bob.call("DELETE", `${own}/members/${ids["bob"]}`)), 422)
    await ok(invite(bob, "bob", "chloe@example.com"))
    assert.strictEqual(await status(bob.call("PUT", `${own}/members/${ids["chloe"]}`, { access: "manage" })), 422)
    await ok(bob.call("DELETE", `${own}/members/${ids["chloe"]}`))
  })
})

describe("shared shapes", () => {
  it("are for the people of the workspace they are shared with", async () => {
    const { id } = await ok(bob.call("POST", "/libraries", { name: "Meubles", items: [] }))
    await ok(bob.call("PATCH", `/libraries/${id}`, { workspaceId: ids["bob"] }))
    const item = { name: "Table", elements: [{ id: "a", type: "rectangle", version: 1, versionNonce: 1, isDeleted: false }] }
    assert.isEmpty(await ok(chloe.call("GET", "/libraries")))
    assert.strictEqual(await status(chloe.call("POST", `/libraries/${id}/items`, item)), 404)
    await ok(invite(bob, "bob", "chloe@example.com", "comment"))
    assert.strictEqual((await ok(chloe.call("GET", "/libraries")))[0].access, "comment")
    assert.strictEqual(await status(chloe.call("POST", `/libraries/${id}/items`, item)), 403)
    await ok(invite(bob, "bob", "chloe@example.com", "edit"))
    await ok(chloe.call("POST", `/libraries/${id}/items`, item))
    assert.strictEqual(await status(chloe.call("DELETE", `/libraries/${id}`)), 403)
    await ok(bob.call("DELETE", `/workspaces/${ids["bob"]}/members/${ids["chloe"]}`))
  })
})

describe("the move from a team to workspaces", () => {
  it("loses no drawing, and shows nobody more than before", async () => {
    const old = await startServer()
    try {
      const people = { alice: old.browser(), bob: old.browser(), chloe: old.browser() }
      await people.alice.signIn("alice")
      for (const who of ["bob", "chloe"] as const) {
        await ok(people.alice.call("POST", "/invites", { email: `${who}@example.com`, role: "member" }))
        await people[who].signIn(who)
      }
      const id = Object.fromEntries(await Promise.all(Object.entries(people).map(async ([who, b]) => [who, (await ok(b.call("GET", "/me"))).user.id as string])))
      const folder = async (name: string) => (await ok(people.alice.call("POST", "/collections", { name }))).id as string
      const [open, chosen, bobs, lost] = [await folder("Ouverte"), await folder("Choisie"), await folder("De Bob"), await folder("Retirée")]
      await make(people.alice, "Pour tous", { collectionId: open })
      await make(people.alice, "Pour Bob", { collectionId: chosen })
      await make(people.alice, "Par Bob", { collectionId: bobs })
      await make(people.alice, "Plus pour Chloé", { collectionId: lost })
      await make(people.alice, "Privé")
      // The tables as version 0.5 left them.
      await old.sql(`
        ALTER TABLE users DROP CONSTRAINT users_role_check;
        UPDATE users SET role = 'edit' WHERE id = '${id["bob"]}';
        UPDATE users SET role = 'read' WHERE id = '${id["chloe"]}';
        ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'edit', 'read'));
        ALTER TABLE collections DROP COLUMN workspace_id, ADD COLUMN team_access text CHECK (team_access IN ('read', 'edit'));
        CREATE TABLE collection_members (
          collection_id uuid NOT NULL REFERENCES collections ON DELETE CASCADE,
          user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
          access text NOT NULL CHECK (access IN ('read', 'edit', 'manage')),
          PRIMARY KEY (collection_id, user_id));
        DROP INDEX drawing_members_user;
        ALTER TABLE invites DROP COLUMN workspace_id, ADD COLUMN collection_id uuid REFERENCES collections ON DELETE CASCADE;
        ALTER TABLE libraries DROP COLUMN workspace_id, ADD COLUMN shared boolean NOT NULL DEFAULT false;
        DROP TABLE workspace_members, workspaces;
        UPDATE collections SET team_access = 'edit' WHERE id = '${open}';
        UPDATE collections SET created_by = '${id["bob"]}' WHERE id = '${bobs}';
        UPDATE collections SET created_by = '${id["chloe"]}' WHERE id = '${lost}';
        INSERT INTO collection_members VALUES ('${chosen}', '${id["bob"]}', 'manage'), ('${bobs}', '${id["bob"]}', 'manage');
        INSERT INTO invites (id, token_hash, email, role, collection_id, access, created_by, expires_at)
          VALUES ('${crypto.randomUUID()}', 'x', 'david@example.com', 'read', '${chosen}', 'read', '${id["alice"]}', now() + interval '1 day');
        DELETE FROM effect_sql_migrations WHERE migration_id >= 4`)
      await old.restart()

      const rights = async (b: Browser) =>
        Object.fromEntries(((await ok(b.call("GET", "/drawings"))) as Array<{ title: string; access: string }>).map((d) => [d.title, d.access]))
      assert.deepStrictEqual(await rights(people.alice), { "Privé": "manage", "Plus pour Chloé": "manage", "Pour Bob": "manage", "Pour tous": "manage" })
      assert.deepStrictEqual(await rights(people.bob), { "Par Bob": "manage", "Pour Bob": "manage", "Pour tous": "edit" })
      assert.deepStrictEqual(await rights(people.chloe), { "Pour tous": "comment" })
      assert.isTrue((await ok(people.chloe.call("GET", "/drawings"))).every((d: { workspaceAccess: unknown }) => d.workspaceAccess === null))
      assert.strictEqual((await ok(people.chloe.call("GET", "/me"))).user.role, "member")
      assert.deepStrictEqual((await ok(people.bob.call("GET", "/collections"))).map((c: { name: string }) => c.name), ["Drafts", "De Bob"])
      // An invitation to a collection still opens an account, and only that.
      assert.deepInclude((await ok(people.alice.call("GET", "/invites")))[0], { role: "member", workspaceId: null, drawingId: null })
      // The new rules work on the converted tables.
      await ok(people.bob.call("POST", `/workspaces/${id["bob"]}/members`, { email: "chloe@example.com", access: "read" }))
      assert.deepStrictEqual(await rights(people.chloe), { "Par Bob": "read", "Pour tous": "comment" })
    } finally {
      await old.end()
    }
  })
})
