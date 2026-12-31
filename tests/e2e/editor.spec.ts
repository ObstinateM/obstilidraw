import { expect, type Page, test } from "@playwright/test"
import { as, box, call, drawing, elementsOf, signIn, text } from "./support.ts"

const canvas = (page: Page) => page.locator("canvas.interactive").first()
const ready = async (page: Page) => {
  await expect(canvas(page)).toBeVisible()
  await expect(page.getByText("Enregistré", { exact: true })).toBeAttached()
}
const rectangle = async (page: Page, x: number, y: number, width = 160, height = 90) => {
  await page.keyboard.press("r")
  await page.mouse.move(x, y)
  if (process.env["SHOTS"]) await page.screenshot({ path: `${process.env["SHOTS"]}/rect.png` })
  await page.mouse.down()
  await page.mouse.move(x + width, y + height, { steps: 5 })
  await page.mouse.up()
}

test("two people draw on the same page", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const bob = await as(browser, "Bob Durand")
  const id = await drawing(alice, "A plusieurs")
  await call(alice, "POST", `/drawings/${id}/members`, { email: "bob@example.com", access: "edit" })
  await alice.goto(`/d/${id}`)
  await bob.goto(`/d/${id}`)
  await ready(alice)
  await ready(bob)

  await rectangle(alice, 500, 300)
  await expect.poll(async () => (await elementsOf(bob, id)).length).toBe(1)
  await rectangle(bob, 800, 300)
  await expect.poll(async () => (await elementsOf(alice, id)).length).toBe(2)
  // Bob moves the shape of Alice, and she still sees both after a reload.
  await bob.keyboard.press("v")
  await bob.mouse.click(501, 340)
  await bob.keyboard.press("ArrowRight")
  await ready(bob)
  await alice.reload()
  await ready(alice)
  expect(await elementsOf(alice, id)).toHaveLength(2)
  // Undo only takes back one's own work.
  await rectangle(alice, 500, 500)
  await expect.poll(async () => (await elementsOf(bob, id)).length).toBe(3)
  await alice.keyboard.press("ControlOrMeta+z")
  await expect.poll(async () => (await elementsOf(bob, id)).length).toBe(2)
})

test("a shape drawn by hand becomes a clean one", async ({ browser }) => {
  const page = await as(browser, "Alice Martin")
  const id = await drawing(page, "A main levée")
  await page.goto(`/d/${id}`)
  await ready(page)
  await page.keyboard.press("Shift+X")
  const stroke = async (points: ReadonlyArray<readonly [number, number]>) => {
    await page.mouse.move(...points[0]!)
    await page.mouse.down()
    for (const point of points) await page.mouse.move(...point, { steps: 3 })
    await page.mouse.up()
  }
  await stroke([[400, 250], [500, 254], [602, 248], [606, 320], [600, 382], [500, 378], [402, 384], [398, 310], [401, 252]])
  await expect.poll(async () => (await elementsOf(page, id)).map((e) => e["type"])).toEqual(["rectangle"])
  await stroke(Array.from({ length: 26 }, (_, i) => [800 + 72 * Math.cos(i / 4), 320 + 70 * Math.sin(i / 4)] as const))
  await expect.poll(async () => (await elementsOf(page, id)).map((e) => e["type"]).sort()).toEqual(["ellipse", "rectangle"])
})

test("edits made without a network are sent when it is back", async ({ browser }) => {
  const page = await as(browser, "Alice Martin")
  const id = await drawing(page, "Sans réseau", [box(400, 300)])
  await page.goto(`/d/${id}`)
  await ready(page)
  await page.context().setOffline(true)
  await rectangle(page, 700, 500)
  await expect(page.getByText(/Hors ligne/)).toBeVisible()
  await page.context().setOffline(false)
  await ready(page)
  await expect.poll(async () => (await elementsOf(page, id)).length).toBe(2)
})

test("comments, mentions and threads", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const bob = await as(browser, "Bob Durand")
  const id = await drawing(alice, "Relecture", [box(400, 300)])
  await call(alice, "POST", `/drawings/${id}/members`, { email: "bob@example.com", access: "comment" })
  await alice.goto(`/d/${id}?panel=comments`)
  await bob.goto(`/d/${id}?panel=comments`)
  await ready(alice)

  await alice.getByRole("button", { name: "Nouveau commentaire" }).click()
  await alice.getByRole("button", { name: "Choisir l'endroit du commentaire" }).click({ position: { x: 540, y: 450 } })
  await alice.getByRole("textbox", { name: "Nouveau commentaire" }).fill("On garde la règle, @Bo")
  await alice.getByRole("button", { name: "Bob Durand", exact: true }).click()
  await alice.getByRole("button", { name: "Envoyer" }).click()
  const thread = bob.locator("article").filter({ hasText: "On garde la règle, @Bob Durand" })
  await expect(thread).toBeVisible()
  await bob.getByRole("button", { name: "Fil d'Alice Martin" }).click()
  await bob.getByLabel("Répondre").fill("Oui, je confirme")
  await bob.getByRole("button", { name: "Envoyer" }).click()
  await expect(alice.getByText("Oui, je confirme")).toBeVisible()
  await alice.getByRole("button", { name: "Résoudre" }).click()
  await expect(bob.getByRole("option", { name: "Résolus (1)" })).toBeAttached()
})

test("history shows, copies and restores a version", async ({ browser }) => {
  const page = await as(browser, "Alice Martin")
  const id = await drawing(page, "Versions", [box(400, 300), text(400, 200, "Avant")])
  await call(page, "POST", `/drawings/${id}/versions`, { name: "Validé" })
  await call(page, "PATCH", `/drawings/${id}/elements`, { elements: [box(800, 300)] })
  await page.goto(`/d/${id}?panel=history`)
  await ready(page)
  await page.getByRole("button", { name: /Validé/ }).click()
  await expect(page.getByText(/Version\s: /)).toBeVisible()
  await page.getByRole("button", { name: "Restaurer cette version" }).click()
  await expect(page.getByText("Version restaurée")).toBeVisible()
  await expect.poll(async () => (await elementsOf(page, id)).length).toBe(2)
})

test("a public link: password, name, comment, embed", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const id = await drawing(alice, "Parcours public", [box(400, 300)])
  await alice.goto(`/d/${id}`)
  await ready(alice)
  await alice.getByRole("button", { name: "Partager" }).click()
  const dialog = alice.getByRole("dialog")
  await dialog.getByRole("button", { name: "Créer un lien" }).click()
  await dialog.getByLabel("Droit du lien").selectOption("comment")
  await dialog.getByLabel("Protéger par un mot de passe").check()
  await dialog.getByLabel("Mot de passe du lien").fill("sesame-ouvre-toi")
  // Another setting changes nothing to a password being typed.
  await dialog.getByLabel("Autoriser les commentaires sans compte").check()
  await expect(dialog.getByLabel("Protéger par un mot de passe")).toBeEnabled()
  await expect(dialog.getByLabel("Protéger par un mot de passe")).toBeChecked()
  await expect(dialog.getByLabel("Mot de passe du lien")).toHaveValue("sesame-ouvre-toi")
  await dialog.getByRole("button", { name: "Protéger" }).click()
  await expect(dialog.getByLabel("Mot de passe du lien")).toBeHidden()
  const address = await dialog.getByLabel("Adresse", { exact: true }).inputValue()

  const guest = await (await browser.newContext()).newPage()
  await guest.goto(address)
  await guest.getByLabel("Mot de passe").fill("faux")
  await guest.getByRole("button", { name: "Ouvrir le dessin" }).click()
  await expect(guest.getByRole("alert")).toHaveText("Ce n'est pas le bon mot de passe")
  await guest.getByLabel("Mot de passe").fill("sesame-ouvre-toi")
  await guest.getByRole("button", { name: "Ouvrir le dessin" }).click()
  await guest.getByLabel("Votre nom").fill("Nadia")
  await guest.getByRole("button", { name: "Continuer" }).click()
  await expect(guest.getByText("Lecture seule")).toBeVisible()
  await guest.getByRole("button", { name: "Commentaires" }).click()
  await guest.getByRole("button", { name: "Nouveau commentaire" }).click()
  await guest.getByRole("button", { name: "Choisir l'endroit du commentaire" }).click({ position: { x: 300, y: 300 } })
  await guest.getByRole("textbox", { name: "Nouveau commentaire" }).fill("Et le bibliobus ?")
  await guest.getByRole("button", { name: "Envoyer" }).click()
  await expect(guest.locator("article p").filter({ hasText: "Et le bibliobus ?" })).toBeVisible()
  expect((await call(alice, "GET", `/drawings/${id}/threads`))[0].comments[0].author.name).toContain("Nadia")

  await guest.goto(address.replace("/l/", "/e/"))
  await expect(guest.getByRole("link", { name: "Ouvrir dans Obstilidraw" })).toBeVisible()
  await dialog.getByRole("button", { name: "Révoquer" }).click()
  await expect(alice.getByText(/Lien révoqué/)).toBeVisible()
  await guest.goto(address)
  await expect(guest.getByText("Ce lien a expiré ou a été révoqué")).toBeVisible()
})

test("shapes are kept in a library and put back", async ({ browser }) => {
  const page = await as(browser, "Alice Martin")
  const id = await drawing(page, "Formes", [box(400, 300)])
  await page.goto(`/d/${id}?panel=shapes`)
  await ready(page)
  await canvas(page).click({ position: { x: 700, y: 750 } })
  await page.keyboard.press("ControlOrMeta+a")
  await page.getByRole("button", { name: "Garder la sélection" }).click()
  const name = `Serveur ${Date.now()}`
  await page.getByLabel("Nom de la forme").fill(name)
  await page.getByRole("button", { name: "Garder", exact: true }).click()
  await page.getByRole("button", { name }).click()
  await expect.poll(async () => (await elementsOf(page, id)).length).toBe(2)
})

test("signed out, a drawing leads to the sign in page and back", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const id = await drawing(alice, "Retour")
  const page = await (await browser.newContext()).newPage()
  await page.goto(`/d/${id}`)
  await expect(page).toHaveURL(/\/sign-in/)
  const go = page.getByRole("link", { name: /SSO/ })
  await signIn(page, "Alice Martin", (await go.getAttribute("href")) ?? "")
  await expect(page).toHaveURL(new RegExp(`/d/${id}`))
})

test("the side panel holds still at every width", async ({ browser }) => {
  const page = await as(browser, "Alice Martin")
  const id = await drawing(page, "Largeurs", [box(0, 0)])
  for (const width of [1300, 1181, 1180, 1060, 1001, 900, 801, 700, 390]) {
    await page.setViewportSize({ width, height: 800 })
    await page.goto(`/d/${id}?panel=history`)
    await expect(page.getByRole("heading", { name: "Historique" })).toBeVisible()
    await page.waitForTimeout(400)
    const places = await page.evaluate(async () => {
      const seen = new Set<string>()
      for (let i = 0; i < 20; i++) {
        await new Promise(requestAnimationFrame)
        const { width, x, y } = document.querySelector(".panel")!.getBoundingClientRect()
        seen.add(`${x} ${y} ${width}`)
      }
      return seen.size
    })
    expect(places, `at ${width} pixels`).toBe(1)
  }
})
