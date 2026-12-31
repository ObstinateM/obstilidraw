import { expect, test } from "@playwright/test"
import { as, box, call, drawing } from "./support.ts"

test("the interface speaks the language of the browser, and changes on request", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin", { locale: "en-GB" })
  await expect(alice.locator("html")).toHaveAttribute("lang", "en")
  await expect(alice.getByRole("button", { name: "New drawing" }).first()).toBeVisible()
  await expect(alice.getByRole("heading", { name: "Drafts", level: 1 })).toBeVisible()

  await alice.getByRole("button", { name: "Your account" }).click()
  await alice.getByRole("menuitem", { name: "Français" }).click()
  await expect(alice.locator("html")).toHaveAttribute("lang", "fr")
  await expect(alice.getByRole("heading", { name: "Brouillons", level: 1 })).toBeVisible()
  await alice.goto("/trash")
  await expect(alice.getByRole("heading", { name: "Corbeille", level: 1 })).toBeVisible()

  // A person who reads neither language gets English.
  const other = await (await browser.newContext({ locale: "de-DE" })).newPage()
  await other.goto("/sign-in")
  await expect(other.getByRole("heading", { name: "Draw together, on your own server." })).toBeVisible()
  await other.getByRole("button", { name: "Français" }).click()
  await expect(other.getByRole("heading", { name: "Dessinez à plusieurs, chez vous." })).toBeVisible()
})

test("no page mixes the two languages", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin", { locale: "en-US" })
  const c = await call(alice, "POST", "/collections", { name: "Plans", teamAccess: null })
  const made = await call(alice, "POST", "/drawings", { title: "Hall", collectionId: c.id, elements: [box(0, 0)] })
  // Names and texts of the other tests are in French: only what the interface says itself is looked at.
  const french = /\b(dessins?|partager|corbeille|réglages|modifié|équipe|annuler|supprimer|aucune?|votre|vous|sauvegarde|historique)\b/i
  const pages: ReadonlyArray<readonly [string, string]> = [
    [`/c/${c.id}`, "New drawing"], ["/settings", "Back up now"], ["/settings/api", "Create a key"], ["/settings/ai", "Save"], [`/d/${made.id}/present`, "Go live"],
    [`/d/${made.id}?panel=history`, "Name the current version"], [`/d/${made.id}?panel=shapes`, "Keep the selection"], [`/d/${made.id}?panel=comments`, "New comment"]
  ]
  for (const [path, words] of pages) {
    await alice.goto(path)
    await expect(alice.getByRole("button", { name: words }).or(alice.getByRole("link", { name: words })).first()).toBeVisible()
    // The other tests make collections, keys and libraries of their own, with French names.
    const others = (await alice.locator("nav[aria-label=Collections], table, .shapes-title").allInnerTexts()).join("\n").split("\n")
    const labels = await alice.locator("button[aria-label], input, textarea, main, aside").evaluateAll((all) =>
      all.map((e) => `${e.getAttribute("aria-label") ?? ""} ${e.getAttribute("placeholder") ?? ""}`))
    const said = [...(await alice.locator("body").innerText()).split("\n").filter((line) => !others.includes(line)), ...labels]
    expect(said.filter((line) => french.test(line)), path).toEqual([])
  }
})

test("the refusals of the server and the history are translated, and old addresses still work", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const id = await drawing(alice, "Ancien lien", [box(0, 0)])
  await alice.goto(`/d/${id}?panneau=historique`)
  await expect(alice).toHaveURL(new RegExp(`/d/${id}\\?panel=history`))
  await expect(alice.getByText("Alice Martin : 1 ajouté")).toBeVisible()
  await alice.goto("/corbeille")
  await expect(alice).toHaveURL(/\/trash$/)
  await alice.goto(`/d/${crypto.randomUUID()}`)
  await expect(alice.getByText("Ce dessin n'existe pas ou ne vous est pas ouvert")).toBeVisible()
})
