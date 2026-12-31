import { Excalidraw } from "@excalidraw/excalidraw"
import type { BinaryFileData } from "@excalidraw/excalidraw/types"
import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { type ReactNode, useEffect, useState } from "react"
import type { Drawing, Element, Version } from "../../shared/Domain.ts"
import { boxOf } from "../../shared/elements.ts"
import { api as server, run } from "../api.ts"
import { instant, moment } from "../format.ts"
import { EDITOR_LANG, heard, quoted, t } from "../i18n.ts"
import { Icon } from "../icons.tsx"
import { refresh, versions as versionsQuery } from "../queries.ts"
import { useTheme } from "../theme.ts"
import { Ask, Bones, Button, Loading, useSay } from "../ui.tsx"
import { type ExcalidrawImperativeAPI, filesOf, filesRecord, place, toExcalidraw, useView, whenLoaded } from "./excalidraw.ts"
import type { Session } from "./session.ts"

/** The server names a version it brings back after the moment it dates from, in the format of machines. */
const MOMENT = /\d{4}-\d\d-\d\dT[\d:.]+Z$/
const nameOf = (name: string) => (MOMENT.test(name) ? heard(name).replace(MOMENT, (at) => instant(new Date(at))) : name)

/** One old version, drawn over the editor, with what changed since the one before. */
const Preview = ({ drawingId, version }: { readonly drawingId: string; readonly version: Version }) => {
  const theme = useTheme()
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null)
  const [onApi] = useState(() => whenLoaded(setApi))
  const [files, setFiles] = useState<ReadonlyArray<BinaryFileData> | null>(null)
  const view = useView(api)
  useEffect(() => {
    let on = true
    void filesOf(drawingId, version.elements).then((f) => on && setFiles(f))
    return () => {
      on = false
    }
  }, [drawingId, version])
  useEffect(() => {
    api?.setViewport({ target: api.getSceneElements(), fit: "scale-down", animation: false })
  }, [api])
  const added = new Set(version.added)
  const changed = new Set(version.changed)
  const all = added.size === version.elements.length
  // A label moves with its shape: one outline for both.
  const marks = all ? [] : version.elements.filter((e) => (added.has(e.id) || changed.has(e.id)) && e["containerId"] == null)
  return (
    <div className="over">
      {files === null ? <Loading wide /> : (
        <Excalidraw
          onExcalidrawAPI={onApi}
          langCode={EDITOR_LANG}
          theme={theme}
          viewModeEnabled
          initialData={{ elements: toExcalidraw(version.elements), appState: { ...version.appState, viewModeEnabled: true }, files: filesRecord(files) }}
        />
      )}
      <div className="editor-title"><Icon name="clock" size={16} /><h1>{t("Version: {when}", { when: instant(version.createdAt) })}</h1></div>
      <div className="pins">
        {marks.map((e: Element) => {
          const b = boxOf(e)
          return (
            <span
              key={e.id}
              className={`mark ${added.has(e.id) ? "added" : "changed"}`}
              style={{ ...place(view, b.x - 6, b.y - 6), width: (b.width + 12) * view.zoom, height: (b.height + 12) * view.zoom }}
            >
              <span>{added.has(e.id) ? t("Added") : t("Changed")}</span>
            </span>
          )
        })}
      </div>
    </div>
  )
}

export const HistoryPanel = ({ drawing, editable, onRestored, onShow, session }: {
  readonly drawing: Drawing
  readonly editable: boolean
  readonly session: Session
  readonly onShow: (node: ReactNode) => void
  readonly onRestored: () => void
}) => {
  const navigate = useNavigate()
  const say = useSay()
  const list = useQuery(versionsQuery(drawing.id))
  const [picked, setPicked] = useState<string | null>(null)
  const [naming, setNaming] = useState(false)
  const [busy, setBusy] = useState(false)
  const version = useQuery({
    queryKey: ["version", drawing.id, picked],
    queryFn: () => run(server.drawings.version({ params: { id: drawing.id, version: picked! } })),
    enabled: picked !== null
  })
  useEffect(() => {
    if (picked === null) onShow(null)
    else if (version.data !== undefined) onShow(<Preview key={version.data.id} drawingId={drawing.id} version={version.data} />)
  }, [picked, version.data, drawing.id, onShow])
  if (list.isPending) return <Bones rows={6} />
  if (list.isError) return <p className="muted">{list.error.message}</p>

  const attempt = async (job: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await job()
    } catch (error) {
      say.error(error)
    } finally {
      setBusy(false)
    }
  }
  const crowd = session.getState().peers.map((p) => p.name)
  const row = (id: string | null, title: string, sub: string) => (
    <button key={id ?? "now"} type="button" className="version" aria-pressed={picked === id} onClick={() => setPicked(id)}>
      <strong>{title}</strong>
      <span>{sub}</span>
    </button>
  )
  return (
    <>
      <div className="versions">
        {row(null, t("Now"), Array.from(new Set(crowd)).join(", ") || t("You"))}
        {list.data.map((v) => row(v.id, moment(v.createdAt), v.name !== null ? quoted(nameOf(v.name)) : t("{names}: {what}", { names: v.authors.join(", "), what: v.summary.split(", ").map(heard).join(", ") })))}
      </div>
      <div className="dock stack tight">
        {editable && <p className="muted small">{t("Restoring makes a new version: nothing is lost.")}</p>}
        {editable && (
          <Button
            kind="primary"
            icon="undo"
            busy={busy}
            disabled={picked === null}
            onClick={() => void attempt(async () => {
              if (picked === null) return
              await run(server.drawings.restoreVersion({ params: { id: drawing.id, version: picked } }))
              setPicked(null)
              await refresh("versions", "drawings")
              onRestored()
            })}
          >
            {t("Restore this version")}
          </Button>
        )}
        <Button
            icon="copy"
            busy={busy}
            disabled={picked === null}
            onClick={() => void attempt(async () => {
              if (picked === null) return
              const copy = await run(server.drawings.copyVersion({ params: { id: drawing.id, version: picked } }))
              await refresh("drawings", "collections")
              onShow(null)
              await navigate({ to: "/d/$id", params: { id: copy.id }, search: {} })
            })}
          >
            {t("Open as a copy")}
        </Button>
        {editable && <Button icon="text" onClick={() => setNaming(true)}>{t("Name the version")}</Button>}
      </div>
      {naming && (
        <Ask
          title={t("Name the version")}
          field={t("Name")}
          initial={nameOf(list.data.find((v) => v.id === picked)?.name ?? "")}
          action={t("Save")}
          onDone={async (name) => {
            await (picked === null
              ? run(server.drawings.nameVersion({ params: { id: drawing.id }, payload: { name } }))
              : run(server.drawings.renameVersion({ params: { id: drawing.id, version: picked }, payload: { name } })))
            await refresh("versions")
          }}
          onClose={() => setNaming(false)}
        />
      )}
    </>
  )
}
