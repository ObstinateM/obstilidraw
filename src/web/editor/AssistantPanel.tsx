import { CaptureUpdateAction, convertToExcalidrawElements, exportToBlob, exportToSvg } from "@excalidraw/excalidraw"
import type { BinaryFileData } from "@excalidraw/excalidraw/types"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { type ReactNode, useEffect, useRef, useState } from "react"
import type { Element } from "../../shared/Domain.ts"
import { alive, bounds, textOf } from "../../shared/elements.ts"
import { api as server, run } from "../api.ts"
import { plural } from "../format.ts"
import { CopyButton } from "../pages/parts.tsx"
import { me } from "../queries.ts"
import { useTheme } from "../theme.ts"
import { Button, Empty, LinkButton, Select, useSay } from "../ui.tsx"
import { cloneElements, type ExcalidrawImperativeAPI, fromExcalidraw, loadFonts, place, toExcalidraw, useView } from "./excalidraw.ts"

const KINDS = [["flowchart", "Organigramme"], ["sequence", "Séquence"], ["er", "Entités et relations"], ["state", "États"]] as const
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
    void exportToSvg({
      elements: toExcalidraw(elements) as never,
      files: Object.fromEntries(files.map((f) => [f.id, f])),
      exportPadding: MARGIN,
      skipInliningFonts: true,
      appState: { exportBackground: false, exportWithDarkMode: theme === "dark" }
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
        <span>Proposition</span>
        <div ref={holder} />
      </div>
    </div>
  )
}

const propose = async (api: ExcalidrawImperativeAPI, prompt: string, kind: Kind): Promise<Proposed> => {
  const { mermaid } = await run(server.ai.diagram({ payload: { prompt, kind } }))
  const [{ parseMermaidToExcalidraw }] = await Promise.all([import("@excalidraw/mermaid-to-excalidraw"), loadFonts()])
  const parsed = await parseMermaidToExcalidraw(mermaid).catch(() => {
    throw new Error("La réponse de l'IA n'est pas un schéma lisible. Relancez, ou précisez la demande.")
  })
  const made = fromExcalidraw(convertToExcalidrawElements(parsed.elements as never, { regenerateIds: true }))
  const size = bounds(made)
  if (size === null) throw new Error("L'IA a rendu un schéma vide. Précisez la demande.")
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
      api.scrollToContent(toExcalidraw(next.elements), { fitToContent: true, animate: true })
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
        <strong>Décrivez le schéma</strong>
        <textarea
          className="input"
          rows={5}
          maxLength={8000}
          value={prompt}
          placeholder="Un lecteur demande un livre déjà sorti. Il rejoint la file d'attente et reçoit un message quand le livre revient."
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && prompt.trim().length > 2) void ask()
          }}
        />
      </label>
      <Select label="Type de schéma" className="select full" value={kind} options={KINDS} onPick={(v) => setKind(v as Kind)} />
      <Button type="submit" kind={proposed === null ? "primary" : "soft"} icon="spark" busy={busy} disabled={prompt.trim().length < 3}>
        {busy ? "L'IA dessine" : proposed === null ? "Dessiner" : "Refaire"}
      </Button>
      {proposed !== null && (
        <div className="box" role="status">
          <strong>Proposition prête</strong>
          <p>{plural(proposed.elements.length, "élément modifiable", "éléments modifiables")}, entourés sur le dessin.</p>
          <div className="row">
            <Button kind="primary" icon="check" onClick={keep}>Garder</Button>
            <Button onClick={() => setProposed(null)}>Écarter</Button>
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
    if (elements.length === 0) return say("Dessinez d'abord une maquette")
    setBusy(true)
    try {
      const image = await exportToBlob({
        elements: toExcalidraw(elements) as never,
        files: api.getFiles(),
        mimeType: "image/png",
        maxWidthOrHeight: 1400,
        exportPadding: 20,
        appState: { exportBackground: true, viewBackgroundColor: "#ffffff" }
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
        <p>Sélectionnez une maquette sur le dessin, ou rien pour tout prendre. L'IA en fait une page HTML.</p>
        <Button kind="primary" icon="spark" busy={busy} onClick={() => void ask()}>{busy ? "L'IA écrit" : "Écrire le code"}</Button>
      </>
    )
  }
  return (
    <>
      <h3>Aperçu</h3>
      {/* No permission at all: the generated page runs no script and reaches nothing of this site. */}
      <iframe className="code-preview" title="Aperçu de la page" sandbox="" srcDoc={html} />
      <h3>Code</h3>
      <pre tabIndex={0}>{html}</pre>
      <div className="row">
        <CopyButton kind="primary" text={html} done="Code copié" />
        <Button icon="spark" busy={busy} onClick={() => void ask()}>Refaire</Button>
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
      <Empty title="L'assistant attend une clé">
        <p>Il fonctionne avec la clé d'un fournisseur d'IA : celle de l'instance, ou la vôtre.</p>
        <LinkButton to="/reglages/ia" icon="key">Ajouter une clé</LinkButton>
      </Empty>
    )
  }
  return (
    <>
      <div className="segments" role="group" aria-label="Outil de l'assistant">
        <button type="button" aria-pressed={tab === "diagram"} onClick={() => onTab("diagram")}>Texte vers dessin</button>
        <button type="button" aria-pressed={tab === "code"} onClick={() => onTab("code")}>Maquette vers code</button>
      </div>
      {tab === "diagram" ? <Diagram api={api} onShow={onShow} /> : <Code api={api} />}
      <p className="muted small panel-foot">
        Le texte et la sélection partent chez le fournisseur choisi. <Link to="/reglages/ia">Utiliser ma clé</Link>
      </p>
    </>
  )
}
