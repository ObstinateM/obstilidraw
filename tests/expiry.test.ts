import { assert, it } from "vitest"
import { startServer } from "./support/server.ts"

// On its own because it waits for real minutes to pass.
it("closes a line that is open when its link runs out", { timeout: 60_000 }, async () => {
  const server = await startServer()
  try {
    const alice = server.browser()
    await alice.signIn("alice")
    const { id } = (await alice.call("POST", "/drawings", { title: "Périmé" })).body as { id: string }
    const { token } = (await alice.call("PUT", `/drawings/${id}/link`, { access: "edit", guestComments: false, expiresAt: null })).body as { token: string }
    const guest = server.browser().live(id, { link: token })
    const owner = alice.live(id)
    await guest.join()
    await owner.join()
    await server.sql(`UPDATE share_links SET expires_at = now() - interval '1 minute' WHERE token = '${token}'`)
    for (let i = 0; i < 40 && guest.closed === null; i++) await new Promise((r) => setTimeout(r, 1000))
    assert.strictEqual(guest.closed, 4000)
    assert.isNull(owner.closed)
  } finally {
    await server.end()
  }
})
