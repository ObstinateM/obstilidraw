import type { BinaryFiles, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types"
import type { Element } from "../../shared/Domain.ts"
import { fileIds } from "../../shared/elements.ts"
import { keepFile, keptFiles, sendFile } from "../offline.ts"
import { fetchFiles } from "./excalidraw.ts"

const RETRY = 5_000

/** Moves the images of one drawing between the editor, this device and the server. */
export class Images {
  private readonly drawingId: string
  private readonly api: ExcalidrawImperativeAPI
  private readonly onRefused: (message: string) => void
  private readonly known = new Set<string>()
  private readonly wanted = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private busy = false
  private stopped = false

  constructor(drawingId: string, api: ExcalidrawImperativeAPI, onRefused: (message: string) => void) {
    this.drawingId = drawingId
    this.api = api
    this.onRefused = onRefused
  }

  /** Images pasted or dropped here: kept on the device first, then sent. */
  async upload(elements: ReadonlyArray<Element>, files: BinaryFiles) {
    let added = false
    for (const id of fileIds(elements)) {
      const file = files[id]
      if (file === undefined || this.known.has(id)) continue
      this.known.add(id)
      const blob = await (await fetch(file.dataURL)).blob()
      await keepFile(this.drawingId, id, file.mimeType, blob)
      added = true
    }
    if (added) await this.flush()
  }

  /** Images the editor misses. They may still be on their way from the browser that added them. */
  async download(elements: ReadonlyArray<Element>) {
    const have = this.api.getFiles()
    for (const id of fileIds(elements)) if (have[id] === undefined) this.wanted.add(id)
    if (this.wanted.size === 0) return
    const files = await fetchFiles(this.drawingId, this.wanted)
    if (this.stopped) return
    for (const f of files) {
      this.wanted.delete(f.id)
      this.known.add(f.id)
    }
    if (files.length > 0) this.api.addFiles(files)
    if (this.wanted.size > 0) this.later()
  }
  /** Images already in the editor when it opened. */
  seen(ids: Iterable<string>) {
    for (const id of ids) this.known.add(id)
  }

  async flush() {
    if (this.busy) return
    this.busy = true
    try {
      for (const file of await keptFiles(this.drawingId)) {
        try {
          await sendFile(file)
        } catch (error) {
          const kind = (error as { kind?: string }).kind
          if (kind === "Invalid" || kind === "Forbidden") this.onRefused((error as Error).message)
          else this.later()
        }
      }
    } finally {
      this.busy = false
    }
  }
  private later() {
    if (this.stopped) return
    this.timer ??= setTimeout(() => {
      this.timer = undefined
      void this.flush()
      if (this.wanted.size > 0) void this.download([])
    }, RETRY)
  }
  stop() {
    this.stopped = true
    clearTimeout(this.timer)
  }
}
