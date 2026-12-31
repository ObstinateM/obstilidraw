import { CaptureUpdateAction, exportScene } from "@excalidraw/excalidraw"
import type { LibraryItems } from "@excalidraw/excalidraw/types"
import { useQuery } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { allows, type Element, type Library, type LibraryItem } from "../../shared/Domain.ts"
import { fold } from "../../shared/elements.ts"
import { api as server, run } from "../api.ts"
import { quoted, t } from "../i18n.ts"
import { client, libraries as librariesQuery, refresh } from "../queries.ts"
import { useTheme } from "../theme.ts"
import { Ask, Bones, Button, Empty, Field, LinkButton, Select, Tag, tip, useSay } from "../ui.tsx"
import { centre, cloneElements, type ExcalidrawImperativeAPI, fromExcalidraw, loadFonts, toExcalidraw } from "./excalidraw.ts"

const MINE = t("My shapes")
const elementsOf = (item: Pick<LibraryItem, "elements">) => item.elements as unknown as ReadonlyArray<Element>

/** Shapes kept with the "add to library" command of the editor go to a library of the person. */
export const storeShapes = async (items: LibraryItems) => {
  const all = await client.fetchQuery(librariesQuery)
  const entries = items.map((i) => ({ name: i.name ?? t("Shape"), elements: i.elements as unknown as LibraryItem["elements"] }))
  const mine = all.find((l) => l.mine && l.name === MINE)
  if (mine === undefined) await run(server.libraries.create({ payload: { name: MINE, items: entries } }))
  else for (const e of entries) await run(server.libraries.addItem({ params: { id: mine.id }, payload: e }))
  await refresh("libraries")
}

export const ShapePicture = ({ item }: { readonly item: LibraryItem }) => {
  const box = useRef<HTMLSpanElement>(null)
  const theme = useTheme()
  useEffect(() => {
    let on = true
    void loadFonts()
      .then(() => exportScene({
        type: "svg",
        data: { elements: toExcalidraw(elementsOf(item)) as never, files: null },
        config: { canvasBackgroundColor: false, theme, padding: 8, skipInliningFonts: true }
      }))
      .then((svg) => {
        if (!on) return
        svg.setAttribute("aria-hidden", "true")
        box.current?.replaceChildren(svg)
      })
      .catch(() => {})
    return () => {
      on = false
    }
  }, [item, theme])
  return <span ref={box} className="shape-picture" />
}

const Shape = ({ api, item }: { readonly api: ExcalidrawImperativeAPI; readonly item: LibraryItem }) => (
  <button
    type="button"
    className="shape lift"
    {...tip(item.name, t("Click, or drag it onto the drawing"))}
    draggable
    onDragStart={(e) => {
      // The canvas reads this type itself, and drops the shape under the pointer.
      e.dataTransfer.setData(
        "application/vnd.excalidrawlib+json",
        JSON.stringify({ type: "excalidrawlib", version: 2, source: "obstilidraw", libraryItems: [{ id: item.id, status: "unpublished", created: 1, name: item.name, elements: item.elements }] })
      )
    }}
    onClick={() => {
      const added = cloneElements(elementsOf(item), centre(api))
      api.updateScene({
        elements: [...api.getSceneElementsIncludingDeleted(), ...toExcalidraw(added)],
        appState: { selectedElementIds: Object.fromEntries(added.map((e) => [e.id, true as const])) },
        captureUpdate: CaptureUpdateAction.IMMEDIATELY
      })
    }}
  >
    <ShapePicture item={item} />
    <span className="clip">{item.name}</span>
  </button>
)

const Keep = ({ api, libraries, onClose }: { readonly api: ExcalidrawImperativeAPI; readonly libraries: ReadonlyArray<Library>; readonly onClose: () => void }) => {
  const mine = libraries.filter((l) => allows(l.access, "edit"))
  const say = useSay()
  const [target, setTarget] = useState(mine[0]?.id ?? "")
  return (
    <Ask
      title={t("Keep the selection")}
      field={t("Name of the shape")}
      text={mine.length === 0
        ? t("It will go to a new library, {title}.", { title: quoted(MINE) })
        : <Select label={t("Library")} className="select full" value={target} options={mine.map((l) => [l.id, l.name])} onPick={setTarget} />}
      action={t("Keep")}
      onDone={async (name) => {
        const ids = api.getAppState().selectedElementIds
        const elements = fromExcalidraw(api.getSceneElements()).filter((e) => ids[e.id] === true || (typeof e["containerId"] === "string" && ids[e["containerId"]] === true))
        const item = { name, elements }
        if (target === "") await run(server.libraries.create({ payload: { name: MINE, items: [item] } }))
        else await run(server.libraries.addItem({ params: { id: target }, payload: item }))
        await refresh("libraries")
        say(t("{title} is kept", { title: quoted(name) }))
      }}
      onClose={onClose}
    />
  )
}

export const ShapesPanel = ({ api }: { readonly api: ExcalidrawImperativeAPI }) => {
  const list = useQuery(librariesQuery)
  const [q, setQ] = useState("")
  const [keeping, setKeeping] = useState(false)
  const say = useSay()
  if (list.isPending) return <Bones rows={3} />
  if (list.isError) return <p className="muted">{list.error.message}</p>
  const wanted = fold(q.trim())
  const shown = list.data
    .map((l) => ({ ...l, items: l.items.filter((i) => wanted === "" || fold(`${i.name} ${l.name}`).includes(wanted)) }))
    .filter((l) => l.items.length > 0)
  return (
    <>
      <Field label={t("Search for a shape")} hidden icon="search" placeholder={t("Search for a shape")} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
      <Button
        icon="plus"
        onClick={() => {
          if (Object.keys(api.getAppState().selectedElementIds).length === 0) say(t("Select something on the drawing first"))
          else setKeeping(true)
        }}
      >
        {t("Keep the selection")}
      </Button>
      {shown.length === 0 && (
        <Empty title={wanted === "" ? t("No shapes yet") : t("No shape with this name")}>
          {wanted === "" && <LinkButton to="/shapes" icon="dl">{t("Import a library")}</LinkButton>}
        </Empty>
      )}
      {shown.map((l) => (
        <section key={l.id}>
          <div className="row shapes-title"><h3 className="clip">{l.name}</h3>{l.workspace !== null && <Tag>{t("Shared")}</Tag>}</div>
          <div className="shapes">{l.items.map((i) => <Shape key={i.id} api={api} item={i} />)}</div>
        </section>
      ))}
      {keeping && <Keep api={api} libraries={list.data} onClose={() => setKeeping(false)} />}
    </>
  )
}
