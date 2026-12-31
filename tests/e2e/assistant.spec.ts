import { expect, test } from "@playwright/test"
import { as, box, drawing, elementsOf, text } from "./support.ts"

test("text to diagram: a proposal, kept or not", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const id = await drawing(alice, "Prêt de livres", [box(0, 0)])
  await alice.goto(`/d/${id}`)
  await alice.getByRole("button", { name: "Ouvrir le panneau" }).click()
  await alice.getByRole("button", { name: "Assistant" }).click()
  await alice.getByRole("textbox", { name: "Décrivez le schéma" }).fill("Un lecteur demande un livre")
  await alice.getByRole("complementary", { name: "Assistant" }).getByRole("button", { name: "Dessiner" }).click()
  await expect(alice.getByText("Proposition prête")).toBeVisible()
  await expect(alice.locator(".proposal svg")).toBeVisible()
  // In the middle of the screen, clear of the tools, wherever the drawing was.
  await expect.poll(async () => (await alice.locator(".proposal").boundingBox())!.y).toBeGreaterThan(80)
  await expect(alice.locator(".proposal")).toBeInViewport({ ratio: 1 })
  await alice.screenshot({ path: "test-results/proposal.png" })
  expect(await elementsOf(alice, id)).toHaveLength(1)

  await alice.getByRole("button", { name: "Garder", exact: true }).click()
  await expect.poll(async () => (await elementsOf(alice, id)).map((e) => e["text"]).filter(Boolean).sort())
    .toEqual(["Demande", "Disponible ?", "File d'attente", "Prêt", "non", "oui"])
  await expect(alice.locator(".proposal")).toHaveCount(0)
})

test("wireframe to code: a page that runs nothing", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const id = await drawing(alice, "Maquette", [box(0, 0), text(20, 30, "Catalogue")])
  await alice.goto(`/d/${id}`)
  await alice.getByRole("button", { name: "Ouvrir le panneau" }).click()
  await alice.getByRole("button", { name: "Assistant" }).click()
  await alice.getByRole("button", { name: "Maquette vers code" }).click()
  await alice.getByRole("button", { name: "Écrire le code" }).click()
  await expect(alice.frameLocator("iframe.code-preview").getByRole("heading", { name: "Catalogue" })).toBeVisible()
  await expect(alice.locator("iframe.code-preview")).toHaveAttribute("sandbox", "")
  await expect(alice.locator("pre")).not.toContainText("<script")
})
