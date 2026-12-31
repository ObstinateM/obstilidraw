import { getRouteApi } from "@tanstack/react-router"
import { useId, useMemo, useState } from "react"
import { allows } from "../../shared/Domain.ts"
import { fileIds } from "../../shared/elements.ts"
import { quoted, t } from "../i18n.ts"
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

const route = getRouteApi("/signed-in/d/$id/present")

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
      say.error(new Error(t("The {format} file could not be made. Try again in a moment.", { format: FORMATS[format] })))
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
      title={t("Download as {format}", { format: FORMATS[format] })}
      onClick={() => void make(format)}
    >
      {at?.format === format && at.done > 0 ? t("{format} {done} of {total}", { format: FORMATS[format], done: at.done, total: slides.length }) : FORMATS[format]}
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
  useTitle(t("Present {title}", { title: drawing.title }))

  const canEdit = allows(drawing.access, "edit")
  const slide = slides.find((s) => s.id === picked) ?? slides[0]!
  const framed = slide.id !== WHOLE
  const keep = (next: ReadonlyArray<SlideView>) => change({ slides: savedSlides(next) })

  if (status === "denied") {
    return <Empty title={t("This drawing is no longer open to you")}><LinkButton to="/" kind="primary">{t("See my drawings")}</LinkButton></Empty>
  }
  return (
    <div className="prepare">
      <header>
        <LinkButton to="/d/$id" params={{ id: drawing.id }} kind="ghost" icon="back" label={t("Back to the drawing")} />
        <h1 className="clip">{t("Present {title}", { title: quoted(drawing.title) })}</h1>
        <Exports id={drawing.id} title={drawing.title} slides={canEdit ? slides : slides.map((s) => ({ ...s, notes: "" }))} scene={scene} />
        {canEdit && <LinkButton to="/d/$id/live" params={{ id: drawing.id }} kind="primary" icon="play">{t("Go live")}</LinkButton>}
      </header>
      <div className="prepare-body">
        <aside aria-label={t("Slides")}>
          <p className="muted small">
            {!framed
              ? t("This drawing has no frame yet: it fits on one slide. To make several, surround parts of the drawing with the Frame tool of the editor (key F).")
              : canEdit
              ? t("One frame of the drawing = one slide. Drag to change the order.")
              : t("One frame of the drawing = one slide.")}
          </p>
          <SlideList slides={slides} current={slide.id} show={show} onPick={setPicked} onOrder={canEdit && framed ? keep : undefined} />
        </aside>
        <main>
          <div className="prepare-slide"><Slide slide={slide} show={show} /></div>
          {canEdit && (
            <div className="prepare-tools">
              <div className="prepare-notes">
                <label htmlFor={notes}>{t("Notes, hidden from the audience")}</label>
                <textarea
                  id={notes}
                  className="input"
                  value={slide.notes}
                  onChange={(e) => keep(slides.map((s) => (s.id === slide.id ? { ...s, notes: e.target.value } : s)))}
                />
              </div>
              <div className="prepare-options">
                <Toggle label={t("The audience follows my view")} checked={deck.followView} onToggle={(followView) => change({ followView })} />
                <PublicAccess id={drawing.id} />
                <Toggle label={t("Animated transitions")} checked={deck.animate} onToggle={(animate) => change({ animate })} />
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
