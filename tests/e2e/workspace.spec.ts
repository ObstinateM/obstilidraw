import { expect, test } from "@playwright/test"
import { as, box, call, drawing, text } from "./support.ts"

const frame = (id: string, x: number, name: string) => box(x, 0, { id, type: "frame", name, width: 800, height: 450, backgroundColor: "transparent" })

test("a drawing from the first click to the trash and back", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const c = await call(alice, "POST", "/collections", { name: "Aller-retour" })
  await alice.goto(`/c/${c.id}`)
  await alice.getByRole("button", { name: "Nouveau dessin" }).first().click()
  await alice.waitForURL(/\/d\//)
  await expect(alice.locator("canvas").first()).toBeVisible()

  await alice.goto(`/c/${c.id}`)
  await expect(alice.getByRole("heading", { name: "Aller-retour", level: 1 })).toBeVisible()
  await alice.getByRole("button", { name: "Actions sur « Sans titre »" }).click()
  await alice.getByRole("menuitem", { name: "Renommer" }).click()
  // In place: the title itself becomes a field.
  await expect(alice.getByLabel("Nom du dessin")).toBeFocused()
  await expect(alice.getByRole("dialog")).toHaveCount(0)
  await alice.keyboard.type("Vitrine de Noël")
  await alice.keyboard.press("Enter")
  await expect(alice.getByRole("link", { name: /Vitrine de Noël/ })).toBeVisible()

  await alice.getByRole("button", { name: "Actions sur « Vitrine de Noël »" }).click()
  await alice.getByRole("menuitem", { name: /corbeille/i }).click()
  await expect(alice.getByRole("link", { name: /Vitrine de Noël/ })).toHaveCount(0)
  await alice.goto("/trash")
  await alice.getByRole("row").filter({ hasText: "Vitrine de Noël" }).getByRole("button", { name: "Restaurer" }).click()
  await expect(alice.getByText("« Vitrine de Noël » est de retour dans Aller-retour")).toBeVisible()
  await alice.goto(`/c/${c.id}`)
  await expect(alice.getByRole("link", { name: /Vitrine de Noël/ })).toBeVisible()
})

test("search finds words inside drawings, whatever the accents", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const id = await drawing(alice, "Affiche", [box(0, 0), text(0, 150, "Soirée kamishibaï")])
  await alice.goto("/")
  await alice.getByRole("searchbox").or(alice.getByPlaceholder("Rechercher")).first().fill("kamishibai")
  await alice.keyboard.press("Enter")
  const hit = alice.getByRole("link", { name: /Affiche/ })
  await expect(hit).toBeVisible()
  await hit.click()
  await alice.waitForURL(new RegExp(id))
})

test("files come in and the whole workspace goes out", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const c = await call(alice, "POST", "/collections", { name: "Entrées" })
  await alice.goto(`/c/${c.id}`)
  const scene = JSON.stringify({ type: "excalidraw", version: 2, source: "test", elements: [box(0, 0)], appState: {}, files: {} })
  const chooser = alice.waitForEvent("filechooser")
  await alice.getByRole("button", { name: "Importer" }).click()
  await (await chooser).setFiles([{ name: "Plan du hall.excalidraw", mimeType: "application/json", buffer: Buffer.from(scene) }])
  await expect(alice.getByRole("link", { name: /Plan du hall/ })).toBeVisible()

  await alice.goto("/settings")
  const download = alice.waitForEvent("download")
  await alice.getByRole("link", { name: "Télécharger l'archive" }).click()
  expect((await download).suggestedFilename()).toMatch(/\.zip$/)
})

test("a presentation: slides, live, a guest who raises a hand", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const id = await drawing(alice, "Exposé", [frame("f1", 0, "Accueil"), text(60, 60, "Bienvenue"), frame("f2", 900, "Suite"), box(1000, 100)])
  const { token } = await call(alice, "PUT", `/drawings/${id}/link`, { access: "read", guestComments: true, expiresAt: null })
  await alice.goto(`/d/${id}/present`)
  await expect(alice.getByText("Accueil")).toBeVisible()
  await alice.goto(`/d/${id}/live`)
  await expect(alice.getByText(/1 (sur|\/) 2/).first()).toBeVisible()

  const guest = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage()
  await guest.goto(`/l/${token}/follow`)
  await guest.getByRole("textbox", { name: "Votre nom" }).fill("Nadia")
  await guest.getByRole("button", { name: "Continuer" }).click()
  await expect(guest.getByText(/1 (sur|\/) 2/).first()).toBeVisible()
  await alice.keyboard.press("ArrowRight")
  await expect(guest.getByText(/2 (sur|\/) 2/).first()).toBeVisible()
  await guest.getByRole("button", { name: "Demander la parole" }).click()
  await expect(alice.getByText(/Nadia/).first()).toBeVisible()
})

test("a window with the slide alone, to share in a call", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const id = await drawing(alice, "Visio", [frame("v1", 0, "Un"), text(60, 60, "Bonjour"), frame("v2", 900, "Deux"), box(1000, 100)])
  await call(alice, "PUT", `/drawings/${id}/deck`, { slides: [{ frameId: "v1", notes: "Ne pas montrer" }, { frameId: "v2", notes: "" }], followView: true, animate: true })
  await alice.goto(`/d/${id}/live`)
  await expect(alice.getByText("Ne pas montrer")).toBeVisible()
  const share = alice.getByRole("button", { name: "Fenêtre à partager" })
  await share.hover()
  await expect(alice.getByText("Partagez cette fenêtre dans Meet, Teams ou Zoom : vos notes restent ici.")).toBeVisible()
  const opened = alice.waitForEvent("popup")
  await share.click()
  const screen = await opened
  await expect(share).toHaveAttribute("aria-pressed", "true")
  await expect(screen.getByRole("img", { name: "Un" })).toBeVisible()
  await expect(screen).toHaveTitle(/^Visio/)
  await expect(screen.getByText("Ne pas montrer")).toHaveCount(0)
  // It is not somebody who follows.
  await expect(alice.getByText("Personne ne suit pour l'instant")).toBeVisible()

  await alice.keyboard.press("ArrowRight")
  await expect(screen.getByRole("img", { name: "Deux" })).toBeVisible()
  // The keys also work in the shared window.
  await screen.keyboard.press("ArrowLeft")
  await expect(alice.getByText("1 sur 2")).toBeVisible()
  await expect(screen.getByRole("img", { name: "Un" })).toBeVisible()
  await alice.reload()
  await expect(alice.getByText("1 sur 2")).toBeVisible()
  await expect(screen.getByRole("img", { name: "Un" })).toBeVisible()

  const closed = screen.waitForEvent("close")
  await alice.getByRole("button", { name: "Terminer" }).click()
  await closed
})

test("the workspace opens without a network", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const id = await drawing(alice, "Hors ligne", [box(0, 0)])
  await alice.goto("/")
  await alice.evaluate(() => navigator.serviceWorker.ready)
  await alice.goto(`/d/${id}`)
  await expect(alice.locator("canvas").first()).toBeVisible()
  await alice.goto("/")
  await expect(alice.getByRole("link", { name: /Hors ligne/ })).toBeVisible()
  await alice.waitForTimeout(1500)

  await alice.context().setOffline(true)
  await alice.reload()
  await alice.getByRole("link", { name: /Hors ligne/ }).click()
  await expect(alice.locator("canvas").first()).toBeVisible()
  await alice.keyboard.press("r")
  const canvas = (await alice.locator("canvas.interactive").boundingBox())!
  await alice.mouse.move(canvas.x + 300, canvas.y + 600)
  await alice.mouse.down()
  await alice.mouse.move(canvas.x + 420, canvas.y + 700, { steps: 5 })
  await alice.mouse.up()
  await alice.waitForTimeout(500)

  await alice.context().setOffline(false)
  await expect.poll(async () => (await call(alice, "GET", `/drawings/${id}`)).elements.length, { timeout: 20_000 }).toBe(2)
})

test("lists kept by an older version do not break the page", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  await drawing(alice, "Ancienne copie", [box(0, 0)])
  await alice.goto(`/c/${(await call(alice, "GET", "/me")).personalCollectionId}`)
  await expect(alice.getByRole("link", { name: /Ancienne copie/ })).toBeVisible()
  await alice.waitForTimeout(500)
  // As version 0.2.0 wrote them: `live` was a boolean, and nothing said which version it was.
  const changed = await alice.evaluate(() =>
    new Promise<number>((resolve, reject) => {
      const asked = indexedDB.open("obstilidraw")
      asked.onerror = () => reject(asked.error)
      asked.onsuccess = () => {
        const done = asked.result.transaction("queries", "readwrite")
        const store = done.objectStore("queries")
        const all = store.getAll()
        let n = 0
        all.onsuccess = () => {
          for (const { shape: _, ...old } of all.result) {
            if (old.key === '["drawings"]' || old.key === '["recent"]') {
              old.data = old.data.map((d: object) => ({ ...d, live: true }))
              n++
            }
            store.put(old)
          }
        }
        done.oncomplete = () => {
          asked.result.close()
          resolve(n)
        }
      }
    })
  )
  expect(changed).toBeGreaterThan(0)
  await alice.route("**/api/v1/drawings*", async (route) => {
    await new Promise((r) => setTimeout(r, 800))
    await route.continue()
  })
  const errors: Array<string> = []
  alice.on("pageerror", (e) => errors.push(e.message))
  await alice.reload()
  await expect(alice.getByRole("link", { name: /Ancienne copie/ })).toBeVisible()
  expect(errors).toEqual([])
})

test("somebody is invited to the whole workspace, then leaves it", async ({ browser }) => {
  const [chloe, david] = [await as(browser, "Chloé Petit"), await as(browser, "David Roy")]
  await call(chloe, "POST", "/collections", { name: "Jardin" })
  await drawing(chloe, "Plan des semis", [box(0, 0)])
  await expect(david.getByText("Chloé Petit")).toHaveCount(0)

  await chloe.goto("/")
  await chloe.getByRole("button", { name: "Personnes : Mon espace" }).click()
  const people = chloe.getByRole("dialog", { name: "Mon espace" })
  await people.getByLabel("Inviter par adresse e-mail").fill("david@example.com")
  await people.getByLabel("Droit de la personne invitée").selectOption("edit")
  await people.getByRole("button", { name: "Inviter" }).click()
  await expect(people.getByText("David Roy")).toBeVisible()
  // Without an account, there is a link to send.
  await people.getByLabel("Inviter par adresse e-mail").fill("emma@example.com")
  await people.getByRole("button", { name: "Inviter" }).click()
  const waiting = people.getByRole("region", { name: "Invitations en attente" })
  await expect(waiting).toContainText("emma@example.com")
  await chloe.context().grantPermissions(["clipboard-read", "clipboard-write"])
  await waiting.getByRole("button", { name: "Copier le lien" }).click()
  await expect(chloe.getByText("Invitation copiée")).toBeVisible()
  expect(await chloe.evaluate(() => navigator.clipboard.readText())).toMatch(/\/invitation\//)

  await david.reload()
  const nav = david.getByRole("navigation", { name: "Chloé Petit" })
  await expect(nav.getByRole("link", { name: /Jardin/ })).toBeVisible()
  await nav.getByRole("link", { name: /Brouillons/ }).click()
  await expect(david.getByRole("link", { name: /Plan des semis/ })).toBeVisible()
  await nav.getByRole("button", { name: "Personnes : Chloé Petit" }).click()
  await david.getByRole("dialog").getByRole("button", { name: /^Actions sur l'espace/ }).click()
  await david.getByRole("menuitem", { name: "Quitter l'espace" }).click()
  await david.getByRole("dialog").getByRole("button", { name: "Quitter" }).click()
  await expect(nav).toHaveCount(0)
  await expect(david.getByRole("link", { name: /Plan des semis/ })).toHaveCount(0)
})

test("a shared workspace is made, filled by two people, then deleted", async ({ browser }) => {
  const [alice, bob] = [await as(browser, "Alice Martin"), await as(browser, "Bob Durand")]
  await alice.goto("/")
  await alice.getByRole("button", { name: "Nouvel espace" }).click()
  await expect(alice.getByRole("dialog").getByRole("textbox")).toBeFocused()
  await alice.keyboard.type("Potager commun")
  await alice.keyboard.press("Enter")
  // The people come first.
  const people = alice.getByRole("dialog", { name: "Potager commun" })
  await people.getByLabel("Inviter par adresse e-mail").fill("bob@example.com")
  await people.getByRole("button", { name: "Inviter" }).click()
  await expect(people.getByText("Bob Durand")).toBeVisible()
  await people.getByLabel("Droits de Bob Durand").selectOption("manage")
  await people.getByRole("button", { name: "Fermer" }).last().click()
  await expect(alice.getByRole("heading", { name: "Général", level: 1 })).toBeVisible()
  await expect(alice.getByText("Potager commun, 2 personnes")).toBeVisible()

  await bob.reload()
  const nav = bob.getByRole("navigation", { name: "Potager commun" })
  await nav.getByRole("link", { name: /Général/ }).click()
  await expect(bob.getByRole("heading", { name: "Général", level: 1 })).toBeVisible()
  await nav.getByRole("button", { name: "Personnes : Potager commun" }).click()
  await bob.getByRole("button", { name: "Actions sur l'espace Potager commun" }).click()
  await bob.getByRole("menuitem", { name: "Renommer" }).click()
  await bob.getByRole("dialog").getByRole("textbox").fill("Verger")
  await bob.keyboard.press("Enter")
  await bob.getByRole("button", { name: "Actions sur l'espace Verger" }).click()
  await bob.getByRole("menuitem", { name: "Supprimer" }).click()
  await bob.getByRole("dialog").getByRole("button", { name: "Supprimer" }).click()
  await expect(bob.getByText("« Verger » est supprimé")).toBeVisible()
  await expect(bob.getByRole("navigation", { name: "Verger" })).toHaveCount(0)
})

test("a single drawing is shared, and nothing else", async ({ browser }) => {
  const [chloe, bob] = [await as(browser, "Chloé Petit"), await as(browser, "Bob Durand")]
  const id = await drawing(chloe, "Serre", [box(0, 0)])
  await drawing(chloe, "Pas pour Bob", [box(0, 0)])
  await chloe.goto(`/d/${id}`)
  await chloe.getByRole("button", { name: "Partager" }).click()
  const share = chloe.getByRole("dialog")
  await share.getByLabel("Inviter par adresse e-mail").fill("bob@example.com")
  await share.getByRole("button", { name: "Inviter" }).click()
  await expect(share.getByText("Bob Durand")).toBeVisible()

  await bob.goto("/shared")
  await expect(bob.getByRole("link", { name: /Serre/ })).toBeVisible()
  await expect(bob.getByRole("link", { name: /Pas pour Bob/ })).toHaveCount(0)
  await bob.getByRole("button", { name: "Actions sur « Serre »" }).click()
  await expect(bob.getByRole("menuitem", { name: /corbeille/i })).toHaveCount(0)
  await bob.getByRole("menuitem", { name: "Quitter ce dessin" }).click()
  await bob.getByRole("dialog").getByRole("button", { name: "Quitter" }).click()
  await expect(bob.getByRole("link", { name: /Serre/ })).toHaveCount(0)
})

test("names change where they are read", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const c = await call(alice, "POST", "/collections", { name: "Ardoise" })
  const { id } = await call(alice, "POST", "/drawings", { title: "Premier jet", collectionId: c.id, elements: [box(0, 0)] })
  await alice.goto(`/c/${c.id}`)
  const title = alice.getByRole("button", { name: "Premier jet", exact: true })
  const before = (await title.boundingBox())!
  await title.click()
  const field = alice.getByLabel("Nom du dessin")
  const during = (await field.boundingBox())!
  expect([during.x, during.y, during.height]).toEqual([before.x, before.y, before.height])
  await field.fill("Perdu")
  await alice.keyboard.press("Escape")
  await expect(title).toBeVisible()
  await title.click()
  await field.fill("Second jet")
  // Leaving the field keeps the name.
  await alice.getByText("1 dessin", { exact: false }).first().click()
  await expect(alice.getByRole("button", { name: "Second jet", exact: true })).toBeVisible()
  await expect.poll(async () => (await call(alice, "GET", `/drawings/${id}`)).title).toBe("Second jet")

  await alice.getByRole("button", { name: "Ardoise", exact: true }).click()
  await alice.getByLabel("Nom de la collection").fill("Tableau noir")
  await alice.keyboard.press("Enter")
  await expect(alice.getByRole("navigation", { name: "Mon espace" }).getByRole("link", { name: /Tableau noir/ })).toBeVisible()

  await alice.getByRole("link", { name: /Second jet/ }).click()
  await alice.waitForURL(/\/d\//)
  await alice.getByRole("button", { name: "Second jet", exact: true }).click()
  await alice.getByLabel("Nom du dessin").fill("Version finale")
  await alice.keyboard.press("Enter")
  await expect.poll(async () => (await call(alice, "GET", `/drawings/${id}`)).title).toBe("Version finale")
  await alice.locator(".main-menu-trigger").click()
  await alice.getByRole("menuitem", { name: "Renommer" }).click()
  await expect(alice.getByLabel("Nom du dessin")).toBeFocused()
})

test("the right button opens the actions of what is under it", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const w = await call(alice, "POST", "/workspaces", { name: "Grenier" })
  const c = (await call(alice, "GET", "/collections")).find((x: { workspace: { id: string } }) => x.workspace.id === w.id)
  await call(alice, "POST", "/drawings", { title: "Malle", collectionId: c.id, elements: [box(0, 0)] })
  await alice.goto(`/c/${c.id}`)
  const nav = alice.getByRole("navigation", { name: "Grenier" })
  const menu = alice.getByRole("menu")
  await alice.getByRole("link", { name: /Malle/ }).click({ button: "right" })
  await expect(menu.getByRole("menuitem")).toHaveText(["Ouvrir dans un nouvel onglet", "Renommer", "Partager", "Dupliquer", "Déplacer", "Exporter", "Mettre à la corbeille"])
  await menu.getByRole("menuitem", { name: "Partager" }).click()
  // Inside what it opened, the right button is not for the card any more.
  await alice.getByRole("dialog").getByRole("heading").first().click({ button: "right" })
  await expect(menu).toHaveCount(0)
  await alice.keyboard.press("Escape")

  await nav.getByRole("link", { name: /Général/ }).click({ button: "right" })
  await menu.getByRole("menuitem", { name: "Renommer" }).click()
  await alice.getByLabel("Nom de la collection").fill("Combles")
  await alice.keyboard.press("Enter")
  await expect(nav.getByRole("link", { name: /Combles/ })).toBeVisible()

  await nav.getByText("Grenier").click({ button: "right" })
  await menu.getByRole("menuitem", { name: "Renommer" }).click()
  await alice.getByLabel("Nom de l'espace").fill("Sous les toits")
  await alice.keyboard.press("Enter")
  const renamed = alice.getByRole("navigation", { name: "Sous les toits" })
  await renamed.getByText("Sous les toits").click({ button: "right" })
  await menu.getByRole("menuitem", { name: "Supprimer" }).click()
  await expect(alice.getByRole("dialog", { name: /Sous les toits/ })).toBeVisible()
  await alice.keyboard.press("Escape")
  await expect(alice.getByRole("dialog")).toHaveCount(0)
})

test("a card is dragged to another collection, small enough to see where", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const from = await call(alice, "POST", "/collections", { name: "Départ" })
  await call(alice, "POST", "/collections", { name: "Arrivée" })
  await call(alice, "POST", "/drawings", { title: "Colis", collectionId: from.id, elements: [box(0, 0)] })
  await alice.goto(`/c/${from.id}`)
  const card = alice.getByRole("article").filter({ hasText: "Colis" })
  const target = alice.getByRole("link", { name: /Arrivée/ })
  const lift = async () => {
    const [a, b] = [(await card.boundingBox())!, (await target.boundingBox())!]
    await alice.mouse.move(a.x + 80, a.y + 60)
    await alice.mouse.down()
    await alice.mouse.move(a.x + 60, a.y + 60, { steps: 3 })
    await alice.mouse.move(b.x + 40, b.y + 12, { steps: 8 })
    await alice.mouse.move(b.x + 44, b.y + 12, { steps: 3 })
  }
  await lift()
  const chip = alice.locator(".drag-chip")
  await expect(chip).toBeVisible()
  await expect(target).toContainText("Déplacer ici")
  await expect.poll(async () => (await chip.boundingBox())!.height).toBeLessThan(60)
  // Let go anywhere else, nothing happens.
  await alice.mouse.move(900, 500, { steps: 4 })
  await alice.mouse.up()
  await expect(chip).toHaveCount(0)
  await expect(card).toBeVisible()
  await lift()
  await alice.mouse.up()
  await expect(alice.getByText("« Colis » est maintenant dans Arrivée")).toBeVisible()
  await expect(card).toHaveCount(0)
  await expect(chip).toHaveCount(0)
})

test("what the screen shows as done is done, even when the page closes at once", async ({ browser }) => {
  const alice = await as(browser, "Alice Martin")
  const c = await call(alice, "POST", "/collections", { name: "Sortie rapide" })
  const { id } = await call(alice, "POST", "/drawings", { title: "Adieu", collectionId: c.id, elements: [box(0, 0)] })
  await alice.goto(`/c/${c.id}`)
  await alice.getByRole("button", { name: "Actions sur « Adieu »" }).click()
  const network = await alice.context().newCDPSession(alice)
  await network.send("Network.enable")
  await network.send("Network.emulateNetworkConditions", { offline: false, latency: 600, downloadThroughput: -1, uploadThroughput: -1 })
  const sent = alice.waitForRequest((r) => r.method() === "DELETE")
  await alice.getByRole("menuitem", { name: /corbeille/i }).click()
  await sent
  await alice.goto("about:blank")
  await expect.poll(async () => (await call(alice, "GET", "/drawings?trash=1")).map((d: { id: string }) => d.id)).toContain(id)
})
