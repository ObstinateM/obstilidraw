import { type DBSchema, type IDBPDatabase, openDB } from "idb"
import type { Drawing, Element } from "../shared/Domain.ts"
import { api, raw, run, urlOf } from "./api.ts"

export interface LocalDrawing {
  readonly id: string
  readonly drawing: Omit<Drawing, "elements" | "appState">
  readonly elements: ReadonlyArray<Element>
  readonly appState: Readonly<Record<string, unknown>>
  /** Elements edited here that the server has not confirmed. */
  readonly pending: ReadonlyArray<string>
  /** Made offline: the server does not know it yet. */
  readonly isNew: boolean
  readonly at: number
}
export interface LocalFile {
  readonly key: string
  readonly drawingId: string
  readonly fileId: string
  readonly mime: string
  readonly data: Blob
}

interface Schema extends DBSchema {
  queries: { key: string; value: { key: string; hash: ReadonlyArray<unknown>; data: unknown; shape?: number } }
  drawings: { key: string; value: LocalDrawing }
  files: { key: string; value: LocalFile; indexes: { drawing: string } }
  meta: { key: string; value: string }
}

const KEEP = 60
/**
 * Raise it when an answer kept on the device changes shape in `src/shared`:
 * lists saved by an older version would otherwise break the page that reads them.
 */
const SHAPE = 2
let opened: Promise<IDBPDatabase<Schema>> | null = null
const db = () =>
  opened ??= openDB<Schema>("obstilidraw", 1, {
    upgrade(d) {
      d.createObjectStore("queries", { keyPath: "key" })
      d.createObjectStore("drawings", { keyPath: "id" })
      d.createObjectStore("files", { keyPath: "key" }).createIndex("drawing", "drawingId")
      d.createObjectStore("meta")
    }
  })

/** Private windows and full disks have no storage: the application then simply works online only. */
const quietly = async <A>(f: () => Promise<A>, fallback: A): Promise<A> => {
  try {
    return await f()
  } catch (error) {
    console.warn("Local storage is not available", error)
    return fallback
  }
}

const listeners = new Set<() => void>()
export const onLocalChange = (f: () => void) => {
  listeners.add(f)
  return () => listeners.delete(f)
}
const changed = () => {
  for (const f of listeners) f()
}

export const saveQuery = (key: ReadonlyArray<unknown>, data: unknown) =>
  quietly(async () => {
    await (await db()).put("queries", { key: JSON.stringify(key), hash: key, data, shape: SHAPE })
  }, undefined)
export const savedQueries = () => quietly(async () => (await (await db()).getAll("queries")).filter((q) => q.shape === SHAPE), [])

export const localDrawing = (id: string) => quietly(async () => (await db()).get("drawings", id), undefined)
export const localDrawings = () => quietly(async () => (await db()).getAll("drawings"), [])
export const saveDrawing = (drawing: LocalDrawing) =>
  quietly(async () => {
    const d = await db()
    await d.put("drawings", drawing)
    changed()
    const all = await d.getAll("drawings")
    const old = all.filter((x) => x.pending.length === 0 && !x.isNew).sort((a, b) => b.at - a.at).slice(KEEP)
    for (const x of old) await d.delete("drawings", x.id)
  }, undefined)
export const forgetDrawing = (id: string) =>
  quietly(async () => {
    const d = await db()
    await d.delete("drawings", id)
    for (const key of await d.getAllKeysFromIndex("files", "drawing", id)) await d.delete("files", key)
    changed()
  }, undefined)

/** Images wait here until the server has them. */
export const keepFile = (drawingId: string, fileId: string, mime: string, data: Blob) =>
  quietly(async () => {
    await (await db()).put("files", { key: `${drawingId}/${fileId}`, drawingId, fileId, mime, data })
  }, undefined)
export const keptFiles = (drawingId: string) =>
  quietly(async () => (await db()).getAllFromIndex("files", "drawing", drawingId), [])
export const sendFile = async (file: LocalFile) => {
  await raw(urlOf(`/drawings/${file.drawingId}/files/${file.fileId}`), {
    method: "PUT",
    body: file.data,
    headers: { "content-type": file.mime }
  })
  await quietly(async () => (await db()).delete("files", file.key), undefined)
}

/** Another person on this browser must not see what the previous one drew. */
export const belongsTo = (userId: string) =>
  quietly(async () => {
    const d = await db()
    const owner = await d.get("meta", "owner")
    if (owner !== undefined && owner !== userId) await wipe()
    await d.put("meta", userId, "owner")
  }, undefined)
export const wipe = () =>
  quietly(async () => {
    const d = await db()
    for (const store of ["queries", "drawings", "files", "meta"] as const) await d.clear(store)
    if ("caches" in window) for (const name of ["images", "thumbnails"]) await caches.delete(name)
    changed()
  }, undefined)

const open = new Set<string>()
/** Drawings on screen send their own edits. */
export const holdDrawing = (id: string) => {
  open.add(id)
  return () => {
    open.delete(id)
  }
}

let flushing = false
/** Sends what was drawn offline. Safe to call at any time: the server merges by element version. */
export const flush = async (): Promise<number> => {
  if (flushing || !navigator.onLine) return 0
  flushing = true
  let sent = 0
  try {
    for (const local of await localDrawings()) {
      if (open.has(local.id) || (local.pending.length === 0 && !local.isNew)) continue
      try {
        if (local.isNew) {
          await run(api.drawings.create({
            payload: {
              id: local.id,
              title: local.drawing.title,
              collectionId: local.drawing.collectionId,
              elements: local.elements,
              appState: local.appState
            }
          }))
        }
        for (const file of await keptFiles(local.id)) await sendFile(file)
        const pending = new Set(local.pending)
        const elements = local.elements.filter((e) => pending.has(e.id))
        if (elements.length > 0) await run(api.drawings.elements({ params: { id: local.id }, payload: { elements } }))
        await saveDrawing({ ...local, pending: [], isNew: false })
        sent++
      } catch (error) {
        console.warn("A drawing could not be sent yet", local.id, error)
      }
    }
  } finally {
    flushing = false
  }
  return sent
}
