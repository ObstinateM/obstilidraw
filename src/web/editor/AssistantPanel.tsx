import { CaptureUpdateAction, convertToExcalidrawElements, exportScene } from "@excalidraw/excalidraw"
import type { BinaryFileData } from "@excalidraw/excalidraw/types"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { type ReactNode, useEffect, useRef, useState } from "react"
import type { Element } from "../../shared/Domain.ts"
import { alive, bounds, textOf } from "../../shared/elements.ts"
import { api as server, run } from "../api.ts"
import { plural, t } from "../i18n.ts"
import { CopyButton } from "../pages/parts.tsx"
import { me } from "../queries.ts"
import { useTheme } from "../theme.ts"
import { Button, Empty, LinkButton, Segments, Select, useSay } from "../ui.tsx"
import { cloneElements, type ExcalidrawImperativeAPI, fromExcalidraw, loadFonts, place, toExcalidraw, useView } from "./excalidraw.ts"

const KINDS = [["flowchart", t("Flowchart")], ["sequence", t("Sequence")], ["er", t("Entities and relations")], ["state", t("States")]] as const
type Kind = (typeof KINDS)[number][0]
const MARGIN = 10
const GAP = 80

interface Proposed {
  readonly elements: ReadonlyArray<Element>
  readonly files: ReadonlyArray<BinaryFileData>
}

/** Shown over the canvas and in nobody else's drawing until it is kept. */
const Proposal = ({ api, elements, files }: Proposed & { readonly api: ExcalidrawImperativeAPI }) => {
  const holder = useRef<HTMLDivElement>(null)
  const view = useView(api)
  const theme = useTheme()
  const box = bounds(elements)
  useEffect(() => {
    let on = true
    void exportScene({
      type: "svg",
      data: { elements: toExcalidraw(elements) as never, files: Object.fromEntries(files.map((f) => [f.id, f])) },
      config: { canvasBackgroundColor: false, theme, padding: MARGIN, skipInliningFonts: true }
    }).then((svg: SVGSVGElement) => {
      if (!on) return
      svg.setAttribute("width", "100%")
      svg.setAttribute("height", "100%")
      holder.current?.replaceChildren(svg)
    })
    return () => {
      on = false
    }
  }, [elements, files, theme])
  if (box === null) return null
  return (
    <div className="pins">
      <div
        className="proposal"
        style={{ ...place(view, box.x - MARGIN, box.y - MARGIN), width: (box.width + 2 * MARGIN) * view.zoom, height: (box.height + 2 * MARGIN) * view.zoom }}
      >
        <span>{t("Proposal")}</span>
        <div ref={holder} />
      </div>
    </div>
  )
}

const propose = async (api: ExcalidrawImperativeAPI, prompt: string, kind: Kind): Promise<Proposed> => {
  const { mermaid } = await run(server.ai.diagram({ payload: { prompt, kind } }))
  const [{ parseMermaidToExcalidraw }] = await Promise.all([import("@excalidraw/mermaid-to-excalidraw"), loadFonts()])
  const parsed = await parseMermaidToExcalidraw(mermaid).catch(() => {
    throw new Error(t("The answer of the AI is not a readable diagram. Try again, or say more."))
  })
  const made = fromExcalidraw(convertToExcalidrawElements(parsed.elements as never, { regenerateIds: true }))
  const size = bounds(made)
  if (size === null) throw new Error(t("The AI returned an empty diagram. Say more about what you want."))
  // Under what is already drawn, so that nothing is covered.
  const taken = bounds(alive(fromExcalidraw(api.getSceneElements())))
  const at = taken === null
    ? undefined
    : { x: taken.x + size.width / 2, y: taken.y + taken.height + GAP + size.height / 2 }
  return { elements: cloneElements(made, at), files: Object.values(parsed.files ?? {}) }
}

const Diagram = ({ api, onShow }: { readonly api: ExcalidrawImperativeAPI; readonly onShow: (node: ReactNode) => void }) => {
  const [prompt, setPrompt] = useState("")
  const [kind, setKind] = useState<Kind>("flowchart")
  const [busy, setBusy] = useState(false)
  const [proposed, setProposed] = useState<Proposed | null>(null)
  const say = useSay()
  useEffect(() => {
    onShow(proposed === null ? null : <Proposal api={api} {...proposed} />)
    return () => onShow(null)
  }, [proposed, api, onShow])

  const ask = async () => {
    setBusy(true)
    setProposed(null)
    try {
      const next = await propose(api, prompt.trim(), kind)
      setProposed(next)
      // Its place, not its elements: the editor ignores those that are not in the drawing yet.
      const target = bounds(next.elements)
      if (target !== null) api.setViewport({ target, fit: "scale-down", offsets: { top: 110, bottom: 70, left: 20, right: 20 } })
    } catch (error) {
      say.error(error)
    } finally {
      setBusy(false)
    }
  }
  const keep = () => {
    if (proposed === null) return
    if (proposed.files.length > 0) api.addFiles([...proposed.files])
    api.updateScene({
      elements: [...api.getSceneElementsIncludingDeleted(), ...toExcalidraw(proposed.elements)],
      appState: { selectedElementIds: Object.fromEntries(proposed.elements.map((e) => [e.id, true as const])) },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY
    })
    setProposed(null)
  }
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault()
        void ask()
      }}
    >
      <label className="stack tight">
        <strong>{t("Describe the diagram")}</strong>
        <textarea
          className="input"
          rows={5}
          maxLength={8000}
          value={prompt}
          placeholder={t("A reader asks for a book that is already out. They join the queue and get a message when the book comes back.")}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && prompt.trim().length > 2) void ask()
          }}
        />
      </label>
      <Select label={t("Kind of diagram")} className="select full" value={kind} options={KINDS} onPick={(v) => setKind(v as Kind)} />
      <Button type="submit" kind={proposed === null ? "primary" : "soft"} icon="spark" busy={busy} disabled={prompt.trim().length < 3}>
        {busy ? t("The AI is drawing") : proposed === null ? t("Draw") : t("Redo")}
      </Button>
      {proposed !== null && (
        <div className="box" role="status">
          <strong>{t("Proposal ready")}</strong>
          <p>{plural(proposed.elements.length, "{n} editable element, outlined on the drawing.", "{n} editable elements, outlined on the drawing.")}</p>
          <div className="row">
            <Button kind="primary" icon="check" onClick={keep}>{t("Keep")}</Button>
            <Button onClick={() => setProposed(null)}>{t("Discard")}</Button>
          </div>
        </div>
      )}
    </form>
  )
}

/** The selection when there is one, else the whole drawing. */
const picked = (api: ExcalidrawImperativeAPI) => {
  const { selectedElementIds: ids } = api.getAppState()
  const all = fromExcalidraw(api.getSceneElements())
  const some = all.filter((e) => ids[e.id] === true || (typeof e["containerId"] === "string" && ids[e["containerId"]] === true))
  return some.length > 0 ? some : all
}
const asDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })

const Code = ({ api }: { readonly api: ExcalidrawImperativeAPI }) => {
  const [busy, setBusy] = useState(false)
  const [html, setHtml] = useState<string | null>(null)
  const say = useSay()
  const ask = async () => {
    const elements = picked(api)
    if (elements.length === 0) return say(t("Draw a wireframe first"))
    setBusy(true)
    try {
      const image = await exportScene({
        type: "png",
        data: { elements: toExcalidraw(elements) as never, files: api.getFiles() },
        config: { canvasBackgroundColor: "#ffffff", maxWidthOrHeight: 1400, padding: 20 }
      })
      const texts = elements.map(textOf).filter((t) => t !== "").join("\n").slice(0, 8000)
      const answer = await run(server.ai.code({ payload: { image: await asDataUrl(image), texts } }))
      setHtml(answer.html)
    } catch (error) {
      say.error(error)
    } finally {
      setBusy(false)
    }
  }
  if (html === null) {
    return (
      <>
        <p>{t("Select a wireframe on the drawing, or nothing to take everything. The AI turns it into an HTML page.")}</p>
        <Button kind="primary" icon="spark" busy={busy} onClick={() => void ask()}>{busy ? t("The AI is writing") : t("Write the code")}</Button>
      </>
    )
  }
  return (
    <>
      <h3>{t("Preview")}</h3>
      {/* No permission at all: the generated page runs no script and reaches nothing of this site. */}
      <iframe className="code-preview" title={t("Preview of the page")} sandbox="" srcDoc={html} />
      <h3>Code</h3>
      <pre tabIndex={0}>{html}</pre>
      <div className="row">
        <CopyButton kind="primary" text={html} done={t("Code copied")} />
        <Button icon="spark" busy={busy} onClick={() => void ask()}>{t("Redo")}</Button>
      </div>
    </>
  )
}

export const AssistantPanel = ({ api, onShow, onTab, tab }: {
  readonly api: ExcalidrawImperativeAPI
  readonly onShow: (node: ReactNode) => void
  readonly tab: "diagram" | "code"
  readonly onTab: (tab: "diagram" | "code") => void
}) => {
  const ready = useQuery(me).data?.instance.ai === true
  if (!ready) {
    return (
      <Empty title={t("The assistant needs a key")}>
        <p>{t("It works with the key of an AI provider: the one of the instance, or your own.")}</p>
        <LinkButton to="/settings/ai" icon="key">{t("Add a key")}</LinkButton>
      </Empty>
    )
  }
  return (
    <>
      <Segments label={t("Assistant tool")} value={tab} options={[["diagram", t("Text to drawing")], ["code", t("Wireframe to code")]]} onPick={onTab} />
      {tab === "diagram" ? <Diagram api={api} onShow={onShow} /> : <Code api={api} />}
      <p className="muted small panel-foot">
        {t("The text and the selection go to the chosen provider.")} <Link to="/settings/ai">{t("Use my key")}</Link>
      </p>
    </>
  )
}
