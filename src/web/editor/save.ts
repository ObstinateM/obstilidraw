import type { Drawing } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { type LocalDrawing, saveDrawing } from "../offline.ts"
import { refresh } from "../queries.ts"
import type { Session } from "./session.ts"

const KEEP_AFTER = 500

/** Copies a session to the device as it changes, so that a closed tab or a lost network costs nothing. */
export const keepLocally = (session: Session, drawing: () => Omit<Drawing, "elements" | "appState">, isNew: () => boolean) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const write = () => {
    clearTimeout(timer)
    timer = undefined
    const local: LocalDrawing = {
      id: session.id,
      drawing: drawing(),
      elements: session.sorted(),
      appState: session.appState,
      pending: session.pendingIds(),
      isNew: isNew(),
      at: Date.now()
    }
    return saveDrawing(local)
  }
  const off = session.on({ keep: () => { timer ??= setTimeout(write, KEEP_AFTER) } })
  const hidden = () => {
    if (document.visibilityState === "hidden" && timer !== undefined) void write()
  }
  document.addEventListener("visibilitychange", hidden)
  void write()
  return () => {
    off()
    document.removeEventListener("visibilitychange", hidden)
    void write()
  }
}

/** A drawing made offline is created with the id this device chose, so the call may be repeated safely. */
export const createOnServer = async (session: Session, drawing: Omit<Drawing, "elements" | "appState">) => {
  await run(api.drawings.create({
    payload: { id: session.id, title: drawing.title, collectionId: drawing.collectionId, appState: session.appState }
  }))
  await refresh("drawings", "collections", "recent")
}
