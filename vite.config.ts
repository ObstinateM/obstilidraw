import react from "@vitejs/plugin-react"
import { cpSync, existsSync } from "node:fs"
import { defineConfig, type Plugin } from "vite"
import { VitePWA } from "vite-plugin-pwa"

// Excalidraw looks for its fonts next to the page: they are served by the instance itself, never by a CDN.
const fonts = new URL("./src/web/public/excalidraw/fonts", import.meta.url)
if (!existsSync(fonts)) {
  cpSync(new URL("./node_modules/@excalidraw/excalidraw/dist/prod/fonts", import.meta.url), fonts, { recursive: true })
}

/** Excalidraw falls back on a public CDN for its fonts. An instance must never call another site by itself. */
const noCdn: Plugin = {
  name: "no-cdn",
  apply: "build",
  transform(code, id) {
    if (!id.includes("@excalidraw/excalidraw/dist") || !code.includes("https://esm.sh/")) return
    return { code: code.replaceAll("https://esm.sh/", "$" + "{location.origin}/"), map: null }
  }
}

/** In French, two tools of the editor carry names that nobody would look for. */
const NAMES = [[/autoshape:"Dessiner pour[^"]*"/, 'autoshape:"Reconnaître les formes"'], [/bucketfill:"Remplissage[^"]*"/, 'bucketfill:"Pot de peinture"']] as const
const clearNames: Plugin = {
  name: "clear-names",
  transform(code, id) {
    if (!id.includes("/locales/fr-FR") || !id.includes("@excalidraw/excalidraw/dist")) return
    return { code: NAMES.reduce((text, [from, to]) => text.replace(from, to), code), map: null }
  }
}

const server = process.env["DEV_API"] ?? "http://localhost:3000"

export default defineConfig({
  root: "src/web",
  define: { "process.env.IS_PREACT": JSON.stringify("false") },
  build: { outDir: "../../dist/web", emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 4000 },
  server: {
    port: 5173,
    strictPort: true,
    // With the slash: "/api" alone would also catch the source file api.ts.
    proxy: Object.fromEntries(["^/api/", "^/auth/", "^/mcp"].map((path) => [path, { target: server, ws: true }]))
  },
  plugins: [
    react(),
    noCdn,
    clearNames,
    VitePWA({
      registerType: "autoUpdate",
      manifest: {
        name: "Obstilidraw",
        short_name: "Obstilidraw",
        description: "Excalidraw drawings, on your own server",
        lang: "en",
        start_url: "/",
        display: "standalone",
        background_color: "#ffffff",
        theme_color: "#6965db",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "/icon-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
        ]
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        // The Chinese font alone weighs 12 MB, and the languages the interface does not speak are never asked for.
        globIgnores: ["**/fonts/Xiaolai/**", "**/assets/!(fr)-[A-Z][A-Z]-*.js"],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//, /^\/auth\//, /^\/mcp/, /^\/e\//],
        runtimeCaching: [
          {
            urlPattern: /\/api\/v1\/drawings\/[^/]+\/files\//,
            handler: "CacheFirst",
            options: { cacheName: "images", expiration: { maxEntries: 500 } }
          },
          {
            urlPattern: /\/api\/v1\/drawings\/[^/]+\/thumbnail\.png/,
            handler: "CacheFirst",
            options: { cacheName: "thumbnails", expiration: { maxEntries: 400 } }
          }
        ]
      }
    })
  ]
})
