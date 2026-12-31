import { expect, test } from "@playwright/test"
import { networkInterfaces } from "node:os"
import { startServer } from "../support/server.ts"

const PASSWORD = "une phrase assez longue"
/** The address of this machine on its network. Browsers trust it less than localhost: no crypto.randomUUID, no clipboard. */
const lan = Object.values(networkInterfaces()).flat().find((n) => n?.family === "IPv4" && !n.internal)?.address

test("a new instance without any provider, opened over plain HTTP", async ({ browser }) => {
  test.skip(lan === undefined, "This machine has no network")
  const port = 3190
  const base = `http://${lan}:${port}`
  const server = await startServer({ OIDC_ISSUER: "", PUBLIC_URL: base }, port)
  try {
    const context = await browser.newContext({ baseURL: base })
    const page = await context.newPage()
    await page.goto("/")
    expect(await page.evaluate(() => window.isSecureContext)).toBe(false)
    await page.getByLabel("Votre nom").fill("Alice Martin")
    await page.getByLabel("Adresse e-mail").fill("alice@example.com")
    await page.getByLabel("Mot de passe").fill(PASSWORD)
    await page.getByRole("button", { name: "Créer mon compte" }).click()
    await page.getByRole("button", { name: "Nouveau dessin" }).first().click()
    await page.waitForURL(/\/d\//)
    await expect(page.locator("canvas").first()).toBeVisible()

    await page.goto("/team")
    await expect(page).toHaveURL(/\/accounts$/)
    await page.getByRole("button", { name: "Inviter" }).click()
    await page.getByLabel("Adresse e-mail").fill("bob@example.com")
    await page.getByRole("button", { name: "Créer le lien" }).click()
    const link = await page.getByLabel("Lien d'invitation").inputValue()
    await page.getByRole("dialog").getByRole("button", { name: "Copier" }).click()
    await expect(page.getByText("Lien copié")).toBeVisible()

    const bob = await (await browser.newContext({ baseURL: base })).newPage()
    await bob.goto(link)
    await expect(bob.getByLabel("Adresse e-mail")).toHaveValue("bob@example.com")
    // From one form to the other and back, the rest of the page stays where it is.
    const title = bob.getByRole("heading", { level: 1 })
    const places = async () => [(await title.boundingBox())!.y, (await bob.getByRole("button", { name: /compte$/ }).last().boundingBox())!.y]
    const before = await places()
    await bob.getByRole("button", { name: "J'ai déjà un compte" }).click()
    await expect(bob.getByRole("button", { name: "Me connecter et accepter" })).toBeVisible()
    expect(await places()).toEqual(before)
    await bob.getByRole("button", { name: "Je n'ai pas encore de compte" }).click()
    expect(await places()).toEqual(before)
    await bob.getByLabel("Votre nom").fill("Bob Durand")
    await bob.getByLabel("Mot de passe").fill(PASSWORD)
    await bob.getByRole("button", { name: "Créer mon compte" }).click()
    await expect(bob.getByRole("button", { name: "Nouveau dessin" }).first()).toBeVisible()

    await page.reload()
    await page.getByRole("button", { name: "Actions sur le compte de Bob Durand" }).click()
    await page.getByRole("menuitem", { name: "Nouveau mot de passe" }).click()
    const reset = await page.getByLabel("Lien", { exact: true }).inputValue()
    await bob.goto(reset)
    await bob.getByLabel("Nouveau mot de passe").fill("une toute autre phrase")
    await bob.getByRole("button", { name: "Enregistrer et me connecter" }).click()
    await expect(bob.getByRole("button", { name: "Nouveau dessin" }).first()).toBeVisible()

    await context.clearCookies()
    await page.goto("/trash")
    await page.getByLabel("Adresse e-mail").fill("alice@example.com")
    await page.getByLabel("Mot de passe").fill("pas la bonne")
    await page.getByRole("button", { name: "Se connecter" }).click()
    await expect(page.getByRole("alert")).toContainText("ne correspond pas")
    await page.getByLabel("Mot de passe").fill(PASSWORD)
    await page.getByRole("button", { name: "Se connecter" }).click()
    await expect(page).toHaveURL(/\/trash$/)
  } finally {
    await server.end()
  }
})
