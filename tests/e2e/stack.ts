/** The production build on its own database, for the browser tests. Run `pnpm build` first. */
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { startServer } from "../support/server.ts"

/** Answers like an AI provider would: a diagram, or a page when it is shown a picture. */
const ai = createServer((request, response) => {
  const chunks: Array<Buffer> = []
  request.on("data", (c: Buffer) => chunks.push(c)).on("end", () => {
    const content = Buffer.concat(chunks).includes("data:image/png")
      ? "<!DOCTYPE html><html lang=\"fr\"><head><title>Page</title></head><body><h1>Catalogue</h1><script>document.title = 'non'</script></body></html>"
      : "flowchart TD\n  A[Demande] --> B{Disponible ?}\n  B -->|oui| C[Prêt]\n  B -->|non| D[File d'attente]"
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify({
      id: "c1", object: "chat.completion", model: "test", created: 1,
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }]
    }))
  })
})
await new Promise<void>((done) => ai.listen(0, "127.0.0.1", done))

const server = await startServer({
  AI_PROVIDER: "openai", AI_API_KEY: "test", AI_MODEL: "test", AI_BASE_URL: `http://127.0.0.1:${(ai.address() as AddressInfo).port}/v1`
}, Number(process.env["E2E_PORT"] ?? 3100))
console.log(`Ready on ${server.base}`)
const stop = () => void server.end().then(() => process.exit())
process.on("SIGINT", stop)
process.on("SIGTERM", stop)
