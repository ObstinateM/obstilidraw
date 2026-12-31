import { expect, type Page, test } from "@playwright/test"
import { as, box, call, drawing } from "./support.ts"

test("everybody sees who is there, and can follow them", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const bob = await as(browser, "Bob Durand")
  const id = await drawing(alice, "Rencontre", [box(400, 300)])
  await call(alice, "POST", `/drawings/${id}/members`, { email: "bob@example.com", access: "edit" })
  await alice.goto(`/d/${id}`)
  await expect(alice.getByText("Enregistré", { exact: true })).toBeAttached()

  // From the list, before opening anything.
  await bob.goto("/shared")
  await expect(bob.getByText("Ouvert par Alice Martin")).toBeVisible()
  await bob.getByRole("button", { name: /^En ligne/ }).hover()
  const card = bob.getByRole("group", { name: /^En ligne/ })
  await expect(card.getByText("Alice Martin")).toBeVisible()
  await card.getByRole("link", { name: "Rencontre" }).click()

  // In the drawing: a message, a face, a bubble, and the view that follows the pointer.
  await expect(alice.getByText("Bob Durand vient d'arriver")).toBeVisible()
  const face = alice.getByRole("button", { name: "Suivre Bob Durand" })
  await face.hover()
  await expect(alice.getByText("Cliquez pour suivre son curseur")).toBeVisible()
  await face.click()
  await expect(alice.getByText("Vous suivez Bob Durand")).toBeVisible()
  await alice.getByRole("button", { name: "Arrêter" }).click()
  await expect(alice.getByText("Vous suivez Bob Durand")).toHaveCount(0)
  await bob.close()
  await expect(alice.getByText("Bob Durand a quitté le dessin")).toBeVisible()
})

/** What moved by itself while the page was loading, as browsers measure it. Below 0.1 is said to be good. */
const shift = async (page: Page, path: string, ready: () => Promise<unknown>) => {
  await page.goto(path)
  await ready()
  await page.waitForTimeout(500)
  return page.evaluate(() =>
    new Promise<{ score: number; what: ReadonlyArray<string> }>((resolve) => {
      let score = 0
      const what: Array<string> = []
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as unknown as ReadonlyArray<{ value: number; hadRecentInput: boolean; sources: ReadonlyArray<{ node: Element | null }> }>) {
          if (entry.hadRecentInput) continue
          score += entry.value
          what.push(...entry.sources.map((s) => (s.node instanceof Element ? `${s.node.tagName}.${s.node.getAttribute("class")}` : "text")))
        }
      }).observe({ type: "layout-shift", buffered: true })
      setTimeout(() => resolve({ score, what }), 100)
    })
  )
}

for (const [size, viewport] of [["wide", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
  test(`nothing moves while a page loads: ${size}`, async ({ browser }) => {
    const page = await as(browser, "Alice Martin", { viewport })
    const me = await call(page, "GET", "/me")
    const id = await drawing(page, "Immobile", [box(100, 100)])
    // Slow answers, each at its own pace, and nothing kept from an earlier visit.
    await page.addInitScript(() => indexedDB.databases().then((all) => {
      for (const { name } of all) indexedDB.deleteDatabase(name!)
    }))
    let count = 0
    await page.route("**/api/v1/**", async (route) => {
      await new Promise((r) => setTimeout(r, 120 + (count++ % 4) * 90))
      await route.continue()
    })
    const heading = (name: string | RegExp) => () => expect(page.getByRole("heading", { name }).first()).toBeAttached()
    const pages: ReadonlyArray<readonly [string, () => Promise<unknown>]> = [
      [`/c/${me.personalCollectionId}`, () => expect(page.getByText("Immobile").first()).toBeVisible()],
      ["/shapes", heading("Formes")],
      ["/trash", heading("Corbeille")],
      ["/accounts", () => expect(page.getByText("alice@example.com").first()).toBeVisible()],
      ["/settings", heading(/sauvegarde/i)],
      ["/settings/api", heading("API et MCP")],
      [`/d/${id}`, () => expect(page.getByText("Enregistré", { exact: true })).toBeAttached()]
    ]
    for (const [path, ready] of pages) {
      const { score, what } = await shift(page, path, ready)
      expect.soft(score, `${path} moved: ${what.join(", ")}`).toBeLessThan(0.02)
    }
  })
}

test("on a phone, nothing of the canvas shows over an open panel", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const id = await drawing(alice, "Panneau", [box(0, 0)])
  await alice.setViewportSize({ width: 390, height: 780 })
  await alice.goto(`/d/${id}?panel=comments`)
  await expect(alice.getByRole("heading", { name: "Commentaires" })).toBeVisible()
  await expect(alice.locator(".main-menu-trigger")).toBeAttached()
  // Down the left edge, where the menu and the tools of the canvas are.
  const covered = await alice.evaluate(() =>
    Array.from({ length: 38 }, (_, i) => document.elementFromPoint(34, 20 + i * 20)).every((e) => e?.closest(".panel") !== null))
  expect(covered).toBe(true)
})

test("a presentation leaves nothing of its look on the other pages", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const id = await drawing(alice, "Coulisses", [box(0, 0, { type: "frame", name: "Une", width: 800, height: 450 })])
  await alice.goto("/accounts")
  const face = alice.getByRole("row").filter({ hasText: "alice@example.com" }).locator(".avatar.live")
  await expect(face).toBeVisible()
  // Without loading the page again: the styles of the presentation stay.
  await alice.evaluate((to) => history.pushState({}, "", to), `/d/${id}/live`)
  await expect(alice.getByRole("button", { name: "Terminer" })).toBeVisible()
  await alice.goBack()
  await expect(face).toBeVisible()
  expect((await face.boundingBox())!.height).toBe(34)
})
