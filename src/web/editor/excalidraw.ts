import type { ExcalidrawElement, OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types"
import type { AppState, BinaryFileData, DataURL, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types"
import { useEffect, useState } from "react"
import type { Element } from "../../shared/Domain.ts"
import { bounds, fileIds } from "../../shared/elements.ts"
import { raw, urlOf } from "../api.ts"
import { uuid } from "../format.ts"
import { keptFiles } from "../offline.ts"

export type { ExcalidrawImperativeAPI }

/** The server only knows the fields it reads; Excalidraw knows them all. Same objects, two descriptions. */
export const toExcalidraw = (elements: ReadonlyArray<Element>) => elements as unknown as ReadonlyArray<OrderedExcalidrawElement>
export const fromExcalidraw = (elements: ReadonlyArray<ExcalidrawElement>) => elements as unknown as ReadonlyArray<Element>

const FONTS = ["Excalifont", "Nunito", "Comic Shanns"]
let fonts: Promise<unknown> | null = null
/** Text is measured when it is drawn: with the font missing, every box would be the wrong size. */
export const loadFonts = () =>
  fonts ??= import("@excalidraw/excalidraw").then(() =>
    Promise.all(FONTS.map((f) => document.fonts.load(`20px "${f}"`, "abcàéèêëîïôûçœÀÉ?!-,").catch(() => [])))
  )

const asDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })

/** Fetches the images of a drawing, those waiting on this device first. */
export const fetchFiles = async (drawingId: string, ids: Iterable<string>): Promise<Array<BinaryFileData>> => {
  const kept = new Map((await keptFiles(drawingId)).map((f) => [f.fileId, f.data]))
  const all = await Promise.all(Array.from(ids, async (id) => {
    try {
      const blob = kept.get(id) ?? (await (await raw(urlOf(`/drawings/${drawingId}/files/${id}`))).blob())
      return { id, mimeType: blob.type, dataURL: (await asDataUrl(blob)) as DataURL, created: 1 } as BinaryFileData
    } catch {
      return null
    }
  }))
  return all.filter((f) => f !== null)
}
export const filesOf = (drawingId: string, elements: ReadonlyArray<Element>) => fetchFiles(drawingId, fileIds(elements))
export const filesRecord = (files: ReadonlyArray<BinaryFileData>) => Object.fromEntries(files.map((f) => [f.id, f]))

/** The editor hands out its API before it has its own drawing: what is done to the scene until then is lost. */
export const whenLoaded = (use: (api: ExcalidrawImperativeAPI) => void) => (api: ExcalidrawImperativeAPI | null) => {
  if (api === null) return
  const off = api.onChange((_, state) => {
    if (state.isLoading) return
    off()
    use(api)
  })
}

export interface View {
  readonly scrollX: number
  readonly scrollY: number
  readonly zoom: number
}
const viewOf = (s: Pick<AppState, "scrollX" | "scrollY" | "zoom">): View => ({ scrollX: s.scrollX, scrollY: s.scrollY, zoom: s.zoom.value })

/** Follows scrolling and zooming, to lay things over the canvas. */
export const useView = (api: ExcalidrawImperativeAPI | null): View => {
  const [view, setView] = useState<View>({ scrollX: 0, scrollY: 0, zoom: 1 })
  useEffect(() => {
    if (api === null) return
    setView(viewOf(api.getAppState()))
    return api.onScrollChange((scrollX, scrollY, zoom) => setView({ scrollX, scrollY, zoom: zoom.value }))
  }, [api])
  return view
}
/** From drawing coordinates to pixels inside the canvas. */
export const place = (view: View, x: number, y: number) => ({ left: (x + view.scrollX) * view.zoom, top: (y + view.scrollY) * view.zoom })

/** The width of the canvas that the side panel leaves in sight. On a phone it covers everything, and will be closed. */
export const widthInSight = (s: Pick<AppState, "width" | "offsetLeft">) => {
  const panel = document.querySelector(".panel")
  const left = panel === null ? s.width : panel.getBoundingClientRect().left - s.offsetLeft
  return left > s.width / 3 ? Math.min(left, s.width) : s.width
}

/** What is in the middle of what is in sight, in drawing coordinates. */
export const centre = (api: ExcalidrawImperativeAPI) => {
  const s = api.getAppState()
  return { x: widthInSight(s) / 2 / s.zoom.value - s.scrollX, y: s.height / 2 / s.zoom.value - s.scrollY }
}

const freshId = () => uuid().replaceAll("-", "").slice(0, 21)
const nonce = () => Math.floor(Math.random() * 2 ** 31)

/** A copy with new identities, whose inner links (labels, arrows, groups, frames) point to the copy. */
export const cloneElements = (elements: ReadonlyArray<Element>, at?: { readonly x: number; readonly y: number }): Array<Element> => {
  const ids = new Map<string, string>()
  const idOf = (id: unknown) => {
    if (typeof id !== "string") return null
    if (!ids.has(id)) ids.set(id, freshId())
    return ids.get(id)!
  }
  const present = new Set(elements.map((e) => e.id))
  const link = (id: unknown) => (typeof id === "string" && present.has(id) ? idOf(id) : null)
  const binding = (b: unknown) => {
    const target = b !== null && typeof b === "object" ? link((b as { elementId?: unknown }).elementId) : null
    return target === null ? null : { ...(b as object), elementId: target }
  }
  const box = bounds(elements)
  const dx = at === undefined || box === null ? 0 : at.x - box.x - box.width / 2
  const dy = at === undefined || box === null ? 0 : at.y - box.y - box.height / 2
  const list = (value: unknown) => (Array.isArray(value) ? value : [])
  return elements.map((e) => ({
    ...e,
    id: idOf(e.id)!,
    x: e.x + dx,
    y: e.y + dy,
    version: 1,
    versionNonce: nonce(),
    seed: nonce(),
    isDeleted: false,
    index: null,
    groupIds: list(e["groupIds"]).map(idOf),
    frameId: link(e["frameId"]),
    boundElements: list(e["boundElements"]).flatMap((b: { id?: unknown }) => {
      const id = link(b.id)
      return id === null ? [] : [{ ...b, id }]
    }),
    ...(e.type === "text" ? { containerId: link(e["containerId"]) } : {}),
    ...(e.type === "arrow" || e.type === "line"
      ? { startBinding: binding(e["startBinding"]), endBinding: binding(e["endBinding"]) }
      : {})
  }))
}

/** The colour Excalidraw gives a cursor comes from this hash of the person's id, and cannot be chosen. */
const hueOf = (id: string) => {
  let hash = 0
  for (let i = 0; i < id.length; i++) hash = (hash << 5) - hash + id.charCodeAt(i)
  return (Math.abs(hash) % 37) * 10
}
const hueOfColor = (color: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16)) as [number, number, number]
  const max = Math.max(r, g, b)
  const range = max - Math.min(r, g, b)
  if (range === 0) return 0
  const turn = max === r ? (g - b) / range : max === g ? 2 + (b - r) / range : 4 + (r - g) / range
  return (turn * 60 + 360) % 360
}
/** An id whose cursor has the colour of the person's avatar. */
export const cursorId = (id: string, color: string): string => {
  const wanted = hueOfColor(color)
  for (let i = 0; i < 400; i++) if (Math.abs(hueOf(`${id}:${i}`) - wanted) <= 6) return `${id}:${i}`
  return id
}
