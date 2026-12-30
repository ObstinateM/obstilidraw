/**
 * A tiny OpenID Connect provider for development and tests. It signs in
 * whoever is picked on its page, so it must never face the internet.
 */
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto"
import { createServer } from "node:http"

export const PEOPLE = {
  alice: { name: "Alice Martin", email: "alice@example.com", groups: ["admins"] },
  bob: { name: "Bob Durand", email: "bob@example.com", groups: [] },
  chloe: { name: "Chloé Petit", email: "chloe@example.com", groups: [] },
  david: { name: "David Roy", email: "david@example.com", groups: [] }
} as const

/** What the provider says instead, for the tests that need another answer. */
export const claims: Partial<Record<keyof typeof PEOPLE, Record<string, unknown>>> = {}

export const startOidc = (port: number) => {
  const issuer = `http://localhost:${port}`
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const codes = new Map<string, { who: keyof typeof PEOPLE; nonce: string; challenge: string; client: string }>()
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", issuer)
    const json = (body: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(body))
    }
    if (url.pathname === "/.well-known/openid-configuration") {
      return json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"]
      })
    }
    if (url.pathname === "/jwks") return json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "1", alg: "RS256", use: "sig" }] })
    if (url.pathname === "/authorize") {
      const who = url.searchParams.get("who") as keyof typeof PEOPLE | null
      if (who === null) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
        return res.end(
          `<title>Test sign in</title><body style="font:16px sans-serif;padding:40px">${
            Object.entries(PEOPLE).map(([id, p]) => `<p><a href="${url.href.replaceAll("&", "&amp;")}&amp;who=${id}">${p.name}</a></p>`).join("")
          }`
        )
      }
      const code = randomUUID()
      codes.set(code, {
        who,
        nonce: url.searchParams.get("nonce") ?? "",
        challenge: url.searchParams.get("code_challenge") ?? "",
        client: url.searchParams.get("client_id") ?? ""
      })
      const back = new URL(url.searchParams.get("redirect_uri") ?? issuer)
      back.searchParams.set("code", code)
      back.searchParams.set("state", url.searchParams.get("state") ?? "")
      res.writeHead(302, { location: back.href })
      return res.end()
    }
    if (url.pathname === "/token") {
      let body = ""
      for await (const chunk of req) body += chunk
      const form = new URLSearchParams(body)
      const grant = codes.get(form.get("code") ?? "")
      codes.delete(form.get("code") ?? "")
      const proof = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url")
      if (grant === undefined || proof !== grant.challenge) return json({ error: "invalid_grant" }, 400)
      const now = Math.floor(Date.now() / 1000)
      const person = PEOPLE[grant.who]
      const text = `${b64({ alg: "RS256", kid: "1", typ: "JWT" })}.${
        b64({
          iss: issuer, sub: `sub-${grant.who}`, aud: grant.client, iat: now, exp: now + 300, nonce: grant.nonce,
          email: person.email, email_verified: true, name: person.name, groups: person.groups, ...claims[grant.who]
        })
      }`
      const id = `${text}.${sign("sha256", Buffer.from(text), privateKey).toString("base64url")}`
      return json({ access_token: randomUUID(), token_type: "Bearer", expires_in: 300, id_token: id })
    }
    json({ error: "not_found" }, 404)
  })
  server.listen(port)
  return server
}

if (import.meta.main) startOidc(Number(process.env["OIDC_PORT"] ?? 5556))
