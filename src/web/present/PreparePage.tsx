import { getRouteApi } from "@tanstack/react-router"
import { useId, useMemo, useState } from "react"
import { allows } from "../../shared/Domain.ts"
import { fileIds } from "../../shared/elements.ts"
import { fetchFiles, filesRecord } from "../editor/excalidraw.ts"
import { useSession } from "../editor/session.ts"
import { saveBlob, useTitle } from "../pages/parts.tsx"
import { Button, Empty, LinkButton, Toggle, useSay } from "../ui.tsx"
import { savedSlides, type SlideView, slidesOf, WHOLE } from "./deck.ts"
import { Open, type Opened, useScene } from "./Open.tsx"
import type { Scene } from "./picture.ts"
import { PublicAccess } from "./PublicAccess.tsx"
import { Slide, useShow } from "./Slide.tsx"
import { SlideList } from "./SlideList.tsx"
import { useDeck } from "./useDeck.ts"

const route = getRouteApi("/signed-in/d/$id/presenter")

export const PreparePage = () => {
  const { id } = route.useParams()
  return <Open key={id} id={id}>{(opened) => <Prepare {...opened} />}</Open>
}

const FORMATS = { pdf: "PDF", pptx: "PPTX" } as const

const Exports = ({ id, scene, slides, title }: {
  readonly id: string
  readonly title: string
  readonly slides: ReadonlyArray<SlideView>
  readonly scene: Scene
}) => {
  const say = useSay()
  const [at, setAt] = useState<{ readonly format: keyof typeof FORMATS; readonly done: number } | null>(null)
  const make = async (format: keyof typeof FORMATS) => {
    setAt({ format, done: 0 })
    try {
      const { toPdf, toPptx } = await import("./files.ts")
      const missing = Array.from(fileIds(scene.elements)).filter((f) => scene.files[f] === undefined)
      const complete = { ...scene, files: { ...scene.files, ...filesRecord(await fetchFiles(id, missing)) } }
      const blob = await (format === "pdf" ? toPdf : toPptx)(title, slides, complete, (done) => setAt({ format, done }))
      saveBlob(blob, `${title}.${format}`)
    } catch (error) {
      console.error(error)
      say.error(new Error(`Le fichier ${FORMATS[format]} n'a pas pu être créé. Réessayez dans un instant.`))
    } finally {
      setAt(null)
    }
  }
  return (["pdf", "pptx"] as const).map((format) => (
    <Button
      key={format}
      icon="dl"
      busy={at?.format === format}
      disabled={at !== null}
      title={`Télécharger en ${FORMATS[format]}`}
      onClick={() => void make(format)}
    >
      {at?.format === format && at.done > 0 ? `${FORMATS[format]} ${at.done} sur ${slides.length}` : FORMATS[format]}
    </Button>
  ))
}

const Prepare = ({ drawing, session }: Opened) => {
  const { status } = useSession(session)
  const scene = useScene(session)
  const show = useShow(scene)
  const [deck, change] = useDeck(drawing)
  const slides = useMemo(() => slidesOf(deck, scene.elements), [deck, scene.elements])
  const [picked, setPicked] = useState<string | null>(null)
  const notes = useId()
  useTitle(`Présenter ${drawing.title}`)

  const canEdit = allows(drawing.access, "edit")
  const slide = slides.find((s) => s.id === picked) ?? slides[0]!
  const framed = slide.id !== WHOLE
  const keep = (next: ReadonlyArray<SlideView>) => change({ slides: savedSlides(next) })

  if (status === "denied") {
    return <Empty title="Ce dessin ne vous est plus ouvert"><LinkButton to="/" kind="primary">Voir mes dessins</LinkButton></Empty>
  }
  return (
    <div className="prepare">
      <header>
        <LinkButton to="/d/$id" params={{ id: drawing.id }} kind="ghost" icon="back" label="Retour au dessin" />
        <h1 className="clip">Présenter « {drawing.title} »</h1>
        <Exports id={drawing.id} title={drawing.title} slides={canEdit ? slides : slides.map((s) => ({ ...s, notes: "" }))} scene={scene} />
        {canEdit && <LinkButton to="/d/$id/direct" params={{ id: drawing.id }} kind="primary" icon="play">Lancer en direct</LinkButton>}
      </header>
      <div className="prepare-body">
        <aside aria-label="Diapositives">
          <p className="muted small">
            {!framed
              ? "Ce dessin n'a pas encore de cadre : il tient en une diapositive. Pour en faire plusieurs, entourez des parties du dessin avec l'outil Cadre de l'éditeur (touche F)."
              : canEdit
              ? "Un cadre du dessin = une diapositive. Glissez pour changer l'ordre."
              : "Un cadre du dessin = une diapositive."}
          </p>
          <SlideList slides={slides} current={slide.id} show={show} onPick={setPicked} onOrder={canEdit && framed ? keep : undefined} />
        </aside>
        <main>
          <div className="prepare-slide"><Slide slide={slide} show={show} /></div>
          {canEdit && (
            <div className="prepare-tools">
              <div className="prepare-notes">
                <label htmlFor={notes}>Notes, cachées au public</label>
                <textarea
                  id={notes}
                  className="input"
                  value={slide.notes}
                  onChange={(e) => keep(slides.map((s) => (s.id === slide.id ? { ...s, notes: e.target.value } : s)))}
                />
              </div>
              <div className="prepare-options">
                <Toggle label="Le public suit ma vue" checked={deck.followView} onToggle={(followView) => change({ followView })} />
                <PublicAccess id={drawing.id} />
                <Toggle label="Transitions animées" checked={deck.animate} onToggle={(animate) => change({ animate })} />
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
