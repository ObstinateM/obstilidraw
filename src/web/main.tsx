import { QueryClientProvider } from "@tanstack/react-query"
import { RouterProvider } from "@tanstack/react-router"
import { createRoot } from "react-dom/client"
import { registerSW } from "virtual:pwa-register"
import { flush } from "./offline.ts"
import { client, refresh, restoreQueries } from "./queries.ts"
import { router } from "./router.tsx"
import "./styles.css"
import { ToastProvider } from "./ui.tsx"

// The embed page lives inside other sites: it needs none of the offline machinery.
if (!location.pathname.startsWith("/e/")) registerSW({ immediate: true })

const sendPending = async () => {
  if ((await flush()) > 0) await refresh("drawings", "recent")
}
window.addEventListener("online", () => void sendPending())

void restoreQueries().then(() => {
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>
  )
  void sendPending()
})
