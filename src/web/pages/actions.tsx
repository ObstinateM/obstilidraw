import { useMutation } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { type ReactNode, useRef, useState } from "react"
import type { Collection, DrawingSummary, Element } from "../../shared/Domain.ts"
import { emptyDeck } from "../../shared/Domain.ts"
import { api, ApiError, raw, run, urlOf } from "../api.ts"
import { uuid } from "../format.ts"
import { heard, named, plural, quoted, t } from "../i18n.ts"
import { localDrawing, saveDrawing } from "../offline.ts"
import { client, drawings, recent, refresh, useMe } from "../queries.ts"
import { Button, Dialog, glide, useSay } from "../ui.tsx"

/**
 * A change made from a button: failures are said, and the lists it touches are
 * read again. `busy` is said when the answer takes its time. `now` shows the
 * result before the server confirms it.
 */
export const useChange = <A = void, B = unknown>(
  change: (input: A) => Promise<B>,
  keys: ReadonlyArray<string>,
  done?: (result: B, input: A) => unknown,
  { busy, now }: { readonly busy?: (input: A) => string; readonly now?: (input: A) => void } = {}
) => {
  const say = useSay()
  return useMutation({
    mutationFn: async (input: A) => {
      const task = busy === undefined ? undefined : say.busy(busy(input))
      try {
        return await change(input)
      } finally {
        task?.done()
      }
    },
    onMutate: async (input) => {
      if (now === undefined) return
      // An answer already on its way would put the old state back.
      await Promise.all(keys.map((key) => client.cancelQueries({ queryKey: [key] })))
      now(input)
    },
    onSuccess: async (result, input) => {
      await refresh(...keys)
      await done?.(result, input)
    },
    onError: async (error) => {
      if (now !== undefined) await refresh(...keys)
      say.error(error)
    }
  })
}

/** Changes one drawing in the lists already on screen. `null` takes it out of them. */
export const editLists = (id: string, change: Partial<DrawingSummary> | null) =>
  glide(() => {
    for (const { queryKey } of [drawings, recent]) {
      client.setQueryData(queryKey, (all) =>
        change === null ? all?.filter((d) => d.id !== id) : all?.map((d) => (d.id === id ? { ...d, ...change } : d)))
    }
  })

export const LISTS = ["drawings", "collections", "recent", "trash"] as const

export const useMoveDrawing = () => {
  const say = useSay()
  return useChange(
    ({ id, to }: { readonly id: string; readonly to: Collection }) =>
      run(api.drawings.update({ params: { id }, payload: { collectionId: to.id } })),
    LISTS,
    (moved, { to }) => say(t("{title} is now in {place}", { title: titleOf(moved), place: named(to.name) })),
    { now: ({ id, to }) => editLists(id, { collectionId: to.id, collectionName: to.name, access: to.access, workspaceAccess: to.access, workspace: to.workspace }) }
  )
}

/** Creates a drawing and opens it. Without a server it is made on this device and sent later. */
export const useNewDrawing = () => {
  const { user } = useMe()
  const navigate = useNavigate()
  return useChange(async (input: {
    readonly in: Pick<Collection, "id" | "name" | "access" | "workspace">
    readonly title?: string
    readonly elements?: ReadonlyArray<Element>
  }) => {
    const { in: collection, title = t("Untitled"), elements = [] } = input
    const id = uuid()
    try {
      await run(api.drawings.create({ payload: { id, title, collectionId: collection.id, elements } }))
    } catch (error) {
      if (!(error instanceof ApiError && error.kind === "Offline")) throw error
      const now = new Date()
      const me = { id: user.id, name: user.name, color: user.color }
      await saveDrawing({
        id,
        drawing: {
          id,
          title,
          collectionId: collection.id,
          collectionName: collection.name,
          workspace: collection.workspace,
          workspaceAccess: collection.access,
          access: collection.access,
          rev: 0,
          createdAt: now,
          updatedAt: now,
          updatedBy: me,
          people: [me],
          live: [],
          mentions: 0,
          deletedAt: null,
          deletedBy: null,
          deck: emptyDeck
        },
        elements,
        appState: {},
        pending: elements.map((e) => e.id),
        isNew: true,
        at: now.getTime()
      })
      if ((await localDrawing(id)) === undefined) throw error
    }
    await navigate({ to: "/d/$id", params: { id }, search: {} })
  }, ["drawings", "collections"])
}

interface Imported {
  readonly drawings: number
  readonly libraries: number
  readonly collections: number
  readonly skipped: ReadonlyArray<{ readonly name: string; readonly reason: string }>
}

const importAll = async (
  files: ReadonlyArray<File>, collectionId: string | undefined, onFile: (file: File, index: number) => void
): Promise<Imported> => {
  let drawings = 0
  let libraries = 0
  let collections = 0
  const skipped: Array<Imported["skipped"][number]> = []
  for (const [index, file] of files.entries()) {
    onFile(file, index)
    try {
      const answer = await raw(urlOf("/import", { name: file.name, collectionId }), { method: "POST", body: file })
      const one = (await answer.json()) as Imported
      drawings += one.drawings
      libraries += one.libraries
      collections += one.collections
      skipped.push(...one.skipped)
    } catch (error) {
      if (!(error instanceof ApiError) || error.kind === "Offline") throw error
      skipped.push({ name: file.name, reason: error.message })
    }
  }
  return { drawings, libraries, collections, skipped }
}

const summary = ({ collections, drawings, libraries }: Imported): string => {
  const parts = [
    ...(drawings > 0 ? [plural(drawings, "{n} drawing", "{n} drawings")] : []),
    ...(libraries > 0 ? [plural(libraries, "{n} shape library", "{n} shape libraries")] : []),
    ...(collections > 0 ? [plural(collections, "{n} new collection", "{n} new collections")] : [])
  ]
  return parts.length === 0 ? t("Nothing was imported") : t("Imported: {list}", { list: parts.join(", ") })
}

/** Render `ui` once in the page, then call `pick` from a button or `send` with dropped files. */
export const useImport = (collectionId?: string, accept = ".excalidraw,.json,.zip,.excalidrawlib"): {
  readonly busy: boolean
  readonly pick: () => void
  readonly send: (files: ReadonlyArray<File>) => void
  readonly ui: ReactNode
} => {
  const say = useSay()
  const input = useRef<HTMLInputElement>(null)
  const [refused, setRefused] = useState<Imported | null>(null)
  const change = useChange(
    async (files: ReadonlyArray<File>) => {
      const task = say.busy(t("Importing"))
      try {
        return await importAll(files, collectionId, (file, i) =>
          task.update(files.length === 1
            ? t("Importing {name}", { name: file.name })
            : t("Importing {name}, {i} of {total}", { name: file.name, i: i + 1, total: files.length })))
      } finally {
        task.done()
      }
    },
    [...LISTS, "libraries"],
    (result) => result.skipped.length > 0 ? setRefused(result) : say(summary(result))
  )
  const send = (files: ReadonlyArray<File>) => {
    if (files.length > 0) change.mutate(files)
  }
  return {
    busy: change.isPending,
    pick: () => input.current?.click(),
    send,
    ui: (
      <>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          accept={accept}
          aria-label={t("Files to import")}
          onChange={(e) => {
            send(Array.from(e.target.files ?? []))
            e.target.value = ""
          }}
        />
        {refused !== null && (
          <Dialog title={summary(refused)} onClose={() => setRefused(null)}>
            <div className="dialog-body">
              <p className="muted">{plural(refused.skipped.length, "{n} item left out:", "{n} items left out:")}</p>
              <ul className="list">
                {refused.skipped.map((s, i) => (
                  <li key={i}><span className="stack tight"><strong>{s.name}</strong><span className="muted small">{heard(s.reason)}</span></span></li>
                ))}
              </ul>
              <div className="dialog-actions"><Button kind="primary" onClick={() => setRefused(null)}>{t("Close")}</Button></div>
            </div>
          </Dialog>
        )}
      </>
    )
  }
}

const LAST = "obstilidraw-collection"
export const rememberCollection = (id: string) => localStorage.setItem(LAST, id)
/** The last collection visited, else the drafts, which come first. */
export const homeCollection = (all: ReadonlyArray<Collection>): Collection | undefined => {
  const last = localStorage.getItem(LAST)
  return all.find((c) => c.id === last) ?? all[0]
}

export const titleOf = (drawing: Pick<DrawingSummary, "title">) => quoted(drawing.title)
