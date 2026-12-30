/** Starts everything needed to work on Obstilidraw: Postgres, a test identity provider, the server and Vite. */
import { spawn, spawnSync } from "node:child_process"

const PG = "obstilidraw-dev-pg"
const running = spawnSync("docker", ["start", PG], { stdio: "ignore" }).status === 0
if (!running) {
  spawnSync("docker", [
    "run", "-d", "--name", PG, "-e", "POSTGRES_USER=obstilidraw", "-e", "POSTGRES_PASSWORD=obstilidraw", "-p", "55432:5432", "postgres:17-alpine"
  ], { stdio: "inherit" })
}

const env = {
  PUBLIC_URL: "http://localhost:5173",
  PORT: "3000",
  DATABASE_URL: "postgres://obstilidraw:obstilidraw@localhost:55432/obstilidraw",
  DATA_DIR: "./data",
  OIDC_ISSUER: "http://localhost:5556",
  OIDC_CLIENT_ID: "obstilidraw",
  OIDC_CLIENT_SECRET: "obstilidraw",
  OIDC_ADMIN_GROUP: "admins",
  ...process.env
}
const run = (command: string, ...args: ReadonlyArray<string>) => spawn(command, args, { env, stdio: "inherit" })
const all = [
  run("node", "tests/support/oidc.ts"),
  run("node", "--watch-path=src/server", "--watch-path=src/shared", "src/server/main.ts"),
  run("node_modules/.bin/vite")
]
const stop = () => {
  for (const child of all) child.kill()
  process.exit()
}
process.on("SIGINT", stop)
process.on("SIGTERM", stop)
