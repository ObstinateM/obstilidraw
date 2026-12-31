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

/** What an action pushed around, by more than what a rounding explains. What it adds or takes away does not count. */
const pushed = async (page: Page, act: () => Promise<unknown>) => {
  await page.waitForTimeout(400)
  await page.evaluate(() => {
    // Somebody else may come online right now: their face is measured where it ends, not on its way in.
    for (const a of document.getAnimations()) if (a.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY) a.finish()
    const places = new Map<Element, DOMRect>()
    for (const el of document.querySelectorAll("#root *, dialog *")) {
      if (el.closest(".excalidraw, svg, .toasts") === null && el.getClientRects().length > 0) places.set(el, el.getBoundingClientRect())
    }
    Object.assign(window, { places })
  })
  await act()
  await page.waitForTimeout(400)
  return page.evaluate(() => {
    const { places } = window as unknown as { places: Map<Element, DOMRect> }
    return Array.from(places).flatMap(([el, was]) => {
      const is = el.getBoundingClientRect()
      const there = el.isConnected && el.getClientRects().length > 0
      return there && Math.abs(is.y - was.y) > 0.6 ? [`${el.tagName}.${el.getAttribute("class")} ${el.textContent?.slice(0, 20)}: ${Math.round(is.y - was.y)}`] : []
    }).slice(0, 4)
  })
}

for (const [size, viewport] of [["wide", { width: 1280, height: 800 }], ["phone", { width: 390, height: 760 }]] as const) {
  test(`what opens pushes nothing: ${size}`, async ({ browser }) => {
    const page = await as(browser, "Alice Martin", { viewport, reducedMotion: "reduce" })
    const id = await drawing(page, "Stable", [box(0, 0), box(900, 0, { type: "frame", name: "Une", width: 800, height: 450 })])
    await call(page, "PUT", `/drawings/${id}/link`, { access: "comment", guestComments: false, expiresAt: null })
    for (const body of ["Un", "Deux"]) await call(page, "POST", `/drawings/${id}/threads`, { x: 120, y: 60, elementId: null, body, mentions: [] })
    await call(page, "POST", `/drawings/${id}/versions`, { name: "Validé" })
    const steps = async (path: string, all: ReadonlyArray<readonly [string, () => Promise<unknown>]>) => {
      await page.goto(path)
      for (const [what, act] of all) expect.soft(await pushed(page, act), what).toEqual([])
    }
    const share = page.getByRole("dialog")
    await page.goto(`/d/${id}`)
    await page.getByRole("button", { name: "Partager" }).click()
    await expect(share.getByLabel("Expiration")).toBeVisible()
    expect.soft(await pushed(page, () => share.getByLabel("Expiration").check()), "expiry").toEqual([])
    expect.soft(await pushed(page, () => share.getByLabel("Protéger par un mot de passe").check()), "password").toEqual([])
    expect.soft(await pushed(page, () => share.getByLabel("Inviter par adresse e-mail").fill("fanny@example.com")), "invitation").toEqual([])
    expect.soft(await pushed(page, () => share.getByText("Intégrer dans une page").click()), "embed").toEqual([])
    await steps(`/d/${id}?panel=comments`, [
      ["reply", () => page.getByRole("button", { name: "Répondre" }).first().click()],
      ["mention", () => page.getByLabel("Répondre").fill("@Ali")]
    ])
    await steps(`/d/${id}?panel=history`, [["version", () => page.getByRole("button", { name: /Validé/ }).click()]])
    await steps(`/d/${id}/present`, [["public access", () => page.getByLabel("Accès par lien sans compte").click()]])
    await steps("/settings/ai", [["provider", () => page.getByLabel("Fournisseur").first().selectOption("openai")]])
  })
}

test("an editor that opens with its panel puts its title in place at once", async ({ browser }) => {
  const page = await as(browser, "Alice Martin", { viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" })
  const id = await drawing(page, "Posé", [box(0, 0)])
  // Every place the title takes, from the first time it is drawn: a fast computer would hide the first ones.
  await page.addInitScript(() => {
    const tops = new Set<number>()
    const look = () => {
      const title = document.querySelector(".editor-title")
      if (title !== null) tops.add(Math.round(title.getBoundingClientRect().top))
      requestAnimationFrame(look)
    }
    look()
    Object.assign(window, { tops })
  })
  await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: 4 })
  await page.goto(`/d/${id}?panel=comments`)
  // Four times slower than a machine that may be slow already.
  await expect(page.getByRole("button", { name: "Nouveau commentaire" })).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => [...(window as unknown as { tops: Set<number> }).tops])).toHaveLength(1)
})

for (const width of [1440, 1280]) {
  test(`the side panel comes over the drawing and moves nothing: ${width}`, async ({ browser }) => {
    const page = await as(browser, "Alice Martin", { viewport: { width, height: 800 }, reducedMotion: "reduce" })
    const id = await drawing(page, "Immobile", [box(0, 0), box(900, 0)])
    // The second pin starts under the panel.
    for (const [x, body] of [[60, "Loin du bord"], [1000, "Au bord"]] as const) {
      await call(page, "POST", `/drawings/${id}/threads`, { x, y: 30, elementId: null, body, mentions: [] })
    }
    await page.goto(`/d/${id}`)
    await expect(page.locator(".pin")).toHaveCount(2)
    const places = () => page.evaluate(() => [".App-toolbar", ".editor-title h1", ".canvas", ".pin"].map((q) => {
      const r = document.querySelector(q)!.getBoundingClientRect()
      return [q, r.x, r.y, r.width]
    }))
    const before = await places()
    await page.getByRole("button", { name: "Ouvrir le panneau" }).click()
    const panel = page.getByRole("complementary", { name: "Commentaires" })
    await expect(panel).toBeVisible()
    await page.waitForTimeout(300)
    expect(await places()).toEqual(before)
    const edge = (await panel.boundingBox())!.x
    const laser = (await page.locator(".ToolIcon__LaserPointer").boundingBox())!
    expect(laser.x + laser.width).toBeLessThan(edge)

    await panel.getByRole("button", { name: "Répondre" }).first().click()
    await expect.poll(async () => (await page.locator(".pin.on").boundingBox())!.x).toBeLessThan(edge - 40)
    // The one in the bar is behind the panel: only the one of the panel is offered.
    await page.getByRole("button", { name: "Partager" }).click()
    await expect(page.getByRole("dialog", { name: /Immobile/ })).toBeVisible()
    await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "Fermer le panneau" }).click()
    await expect(page.getByRole("button", { name: "Ouvrir le panneau" })).toBeVisible()
  })
}
