import { type APIRequestContext, type Browser, expect, type Page } from "@playwright/test"

export type Who = "Alice Martin" | "Bob Durand" | "Chloé Petit" | "David Roy"
const EMAIL: Record<Who, string> = {
  "Alice Martin": "alice@example.com", "Bob Durand": "bob@example.com", "Chloé Petit": "chloe@example.com", "David Roy": "david@example.com"
}
const BASE = `http://localhost:${process.env["E2E_PORT"] ?? 3100}`
const ORIGIN = { origin: BASE }

export const signIn = async (page: Page, who: Who, path = "/auth/login?to=/") => {
  await page.goto(path)
  await page.getByRole("link", { name: who }).click()
  await page.waitForURL((url) => url.origin === BASE)
}

/** Alice is the admin of the test instance; the others get in through an invitation. */
export const as = async (browser: Browser, who: Who, options: Parameters<Browser["newContext"]>[0] = {}) => {
  const context = await browser.newContext(options)
  const page = await context.newPage()
  await signIn(page, who)
  if ((await (await context.request.get("/api/v1/me")).json()).user === null) {
    const admin = await browser.newContext()
    await signIn(await admin.newPage(), "Alice Martin")
    const answer = await (await admin.request.post("/api/v1/invites", { headers: ORIGIN, data: { email: EMAIL[who], role: "member" } })).text()
    await admin.close()
    await signIn(page, who)
    // Another test may have let them in meanwhile: what counts is that they are.
    expect((await (await context.request.get("/api/v1/me")).json()).user, answer).not.toBeNull()
  }
  return page
}

export const call = async (page: { readonly request: APIRequestContext }, method: string, path: string, data?: unknown) => {
  const response = await page.request.fetch(`/api/v1${path}`, { method, headers: ORIGIN, ...(data === undefined ? {} : { data }) })
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text().catch(() => "")}`).toBe(true)
  return response.status() === 204 ? null : response.json()
}

let count = 0
export const box = (x: number, y: number, more: Record<string, unknown> = {}) => ({
  id: `box-${Date.now()}-${count++}`, type: "rectangle", x, y, width: 180, height: 90, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "#a5d8ff",
  fillStyle: "hachure", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: { type: 3 },
  seed: 1 + count, version: 1, versionNonce: count, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, ...more
})
export const text = (x: number, y: number, value: string) =>
  box(x, y, {
    type: "text", text: value, originalText: value, fontSize: 28, fontFamily: 5, textAlign: "left", verticalAlign: "top", containerId: null, lineHeight: 1.25,
    autoResize: true, width: value.length * 15, height: 35, backgroundColor: "transparent", roundness: null
  })

export const drawing = async (page: Page, title: string, elements: ReadonlyArray<unknown> = []): Promise<string> => {
  const me = await call(page, "GET", "/me")
  const made = await call(page, "POST", "/drawings", { title, collectionId: me.personalCollectionId, elements })
  return made.id
}
export const elementsOf = async (page: Page, id: string): Promise<ReadonlyArray<Record<string, any>>> =>
  (await call(page, "GET", `/drawings/${id}`)).elements.filter((e: { isDeleted: boolean }) => !e.isDeleted)
