/** Runs the real server, on its own database, for tests that only talk to it from the outside. */
import { type ChildProcess, spawn } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import pg from "pg"
import type { ClientMessage, ServerMessage } from "../../src/shared/Protocol.ts"
import { type PEOPLE, startOidc } from "./oidc.ts"

const admin = process.env["TEST_DATABASE_URL"] ?? "postgres://postgres:test@localhost:55433/postgres"
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address() as { port: number }
      s.close(() => resolve(port))
    })
  })
const statement = async (text: string, url = admin) => {
  const db = new pg.Client({ connectionString: url })
  await db.connect()
  try {
    return await db.query(text)
  } finally {
    await db.end()
  }
}

export interface Answer {
  readonly status: number
  /** Tests read whatever came back. */
  readonly body: any
  readonly headers: Headers
}

export class Browser {
  readonly base: string
  readonly jar = new Map<string, string>()
  readonly headers: Record<string, string>
  constructor(base: string, headers: Record<string, string> = {}) {
    this.base = base
    this.headers = headers
  }
  cookie() {
    return Array.from(this.jar, ([k, v]) => `${k}=${v}`).join("; ")
  }
  async fetch(url: string, init: RequestInit = {}) {
    const response = await fetch(new URL(url, this.base), {
      redirect: "manual",
      ...init,
      headers: { ...(this.jar.size > 0 ? { cookie: this.cookie() } : {}), ...this.headers, ...(init.headers as Record<string, string>) }
    })
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";")
      const at = pair!.indexOf("=")
      const value = pair!.slice(at + 1)
      if (value === "" || /max-age=0/i.test(line)) this.jar.delete(pair!.slice(0, at))
      else this.jar.set(pair!.slice(0, at), value)
    }
    return response
  }
  async call(method: string, path: string, data?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
    const response = await this.fetch(path.startsWith("/auth") || path.startsWith("/mcp") ? path : `/api/v1${path}`, {
      method,
      headers: { ...(data === undefined ? {} : { "content-type": "application/json" }), ...headers },
      ...(data === undefined ? {} : { body: JSON.stringify(data) })
    })
    const text = await response.text()
    const json = (response.headers.get("content-type") ?? "").includes("json") && text !== ""
    return { status: response.status, body: json ? JSON.parse(text) : text, headers: response.headers }
  }
  /** Goes through the whole OpenID Connect round trip and returns the page it ends on. */
  async signIn(who: keyof typeof PEOPLE, path = "/auth/login?to=/"): Promise<string> {
    let next = new URL((await this.fetch(path)).headers.get("location")!, this.base)
    next.searchParams.set("who", who)
    next = new URL((await fetch(next, { redirect: "manual" })).headers.get("location")!)
    return (await this.fetch(next.href)).headers.get("location") ?? ""
  }
  live(id: string, query: Record<string, string> = {}, origin = this.base) {
    const url = new URL(`/api/v1/drawings/${id}/live`, this.base.replace("http", "ws"))
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v)
    return new Tab(url, { cookie: this.cookie(), origin })
  }
}

type Message<T extends ServerMessage["_tag"]> = Extract<ServerMessage, { _tag: T }>
/** One WebSocket, with everything it received. */
export class Tab {
  readonly got: Array<ServerMessage> = []
  readonly socket: WebSocket
  closed: number | null = null
  private wake: Array<() => void> = []
  constructor(url: URL, headers: Record<string, string>) {
    // Node accepts headers here, which browsers do not.
    this.socket = new WebSocket(url, { headers } as never)
    this.socket.onmessage = (e) => {
      this.got.push(JSON.parse(String(e.data)))
      this.stir()
    }
    this.socket.onclose = (e) => {
      this.closed = e.code
      this.stir()
    }
  }
  private stir() {
    for (const f of this.wake.splice(0)) f()
  }
  private async until<A>(look: () => A | undefined, what: string): Promise<A> {
    const limit = Date.now() + 8000
    for (;;) {
      const found = look()
      if (found !== undefined) return found
      if (Date.now() > limit) throw new Error(`Waited for ${what}, got ${this.got.map((m) => m._tag).join(", ")} (closed: ${this.closed})`)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 200)
        this.wake.push(() => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
  }
  /** The first message of this kind that has not been taken yet. */
  next<T extends ServerMessage["_tag"]>(tag: T, ok: (m: Message<T>) => boolean = () => true): Promise<Message<T>> {
    return this.until(() => {
      const i = this.got.findIndex((m) => m._tag === tag && ok(m as Message<T>))
      return i === -1 ? undefined : (this.got.splice(i, 1)[0] as Message<T>)
    }, tag)
  }
  end = () => this.until(() => this.closed ?? undefined, "the end of the connection")
  send(message: ClientMessage) {
    this.socket.send(JSON.stringify(message))
  }
  async join(elements: ReadonlyArray<ReturnType<typeof shape>> = []) {
    await this.until(() => (this.socket.readyState === WebSocket.OPEN ? true : undefined), "the connection")
    this.send({ _tag: "Join", elements })
    return this.next("Welcome")
  }
}

export const shape = (id: string, more: Record<string, unknown> = {}) => ({
  id, type: "rectangle", x: 0, y: 0, width: 100, height: 50, version: 1, versionNonce: 1, isDeleted: false, index: "a0", ...more
})

export const startServer = async (settings: Record<string, string> = {}, fixedPort?: number) => {
  const name = `t_server_${crypto.randomUUID().replaceAll("-", "")}`
  await statement(`CREATE DATABASE ${name}`)
  const database = new URL(admin)
  database.pathname = `/${name}`
  const data = await mkdtemp(join(tmpdir(), "obstilidraw-server-"))
  const [port, oidcPort] = [fixedPort ?? await freePort(), await freePort()]
  const oidc = startOidc(oidcPort)
  const base = `http://localhost:${port}`
  const env: Record<string, string> = {
    PATH: process.env["PATH"] ?? "", PORT: String(port), PUBLIC_URL: base, DATABASE_URL: database.href, DATA_DIR: data,
    OIDC_ISSUER: `http://localhost:${oidcPort}`, OIDC_CLIENT_ID: "obstilidraw", OIDC_CLIENT_SECRET: "obstilidraw", OIDC_ADMIN_GROUP: "admins", ...settings
  }
  let child: ChildProcess
  let output = ""
  const start = async () => {
    child = spawn("node", ["src/server/main.ts"], { env, stdio: ["ignore", "pipe", "pipe"] })
    child.stdout!.on("data", (d) => (output += d))
    child.stderr!.on("data", (d) => (output += d))
    for (let i = 0; i < 150; i++) {
      if (await fetch(`${base}/api/v1/health`).then((r) => r.ok, () => false)) return
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error(`The server did not start:\n${output}`)
  }
  const stop = async (signal: NodeJS.Signals = "SIGTERM") => {
    const gone = new Promise((r) => child.once("exit", r))
    child.kill(signal)
    await gone
  }
  await start()
  return {
    base,
    env,
    output: () => output,
    browser: (headers?: Record<string, string>) => new Browser(base, headers),
    sql: (text: string) => statement(text, database.href),
    restart: async (signal?: NodeJS.Signals) => {
      await stop(signal)
      await start()
    },
    end: async () => {
      await stop()
      oidc.close()
      oidc.closeAllConnections()
      await statement(`DROP DATABASE ${name} WITH (FORCE)`)
      await rm(data, { recursive: true, force: true })
    }
  }
}
export type Server = Awaited<ReturnType<typeof startServer>>
