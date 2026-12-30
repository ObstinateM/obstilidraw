import { defineConfig } from "@playwright/test"

/** The tests drive the production build (`pnpm build`), started here on its own database. */
const base = `http://localhost:${process.env["E2E_PORT"] ?? 3100}`

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  fullyParallel: true,
  workers: 4,
  reporter: [["list"]],
  use: {
    baseURL: base, locale: "fr-FR", viewport: { width: 1440, height: 900 }, trace: "retain-on-failure",
    // For a machine that already has another build of Chromium.
    ...(process.env["CHROMIUM"] === undefined ? {} : { launchOptions: { executablePath: process.env["CHROMIUM"] } })
  },
  webServer: {
    command: "node tests/e2e/stack.ts",
    url: `${base}/api/v1/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 }
  }
})
