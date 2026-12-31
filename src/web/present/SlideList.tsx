import { type KeyboardEvent, useEffect, useRef, useState } from "react"
import { move, type SlideView } from "./deck.ts"
import { type Show, Slide } from "./Slide.tsx"
import { t } from "../i18n.ts"

const focusOn = (list: HTMLOListElement | null, id: string) =>
  list?.querySelector<HTMLElement>(`[data-slide="${CSS.escape(id)}"]`)?.focus()

/** The slides in order. Sorted with the mouse, or with Alt and the arrows. */
export const SlideList = ({ current, onOrder, onPick, show, slides }: {
  readonly slides: ReadonlyArray<SlideView>
  readonly current: string
  readonly show: Show
  readonly onPick: (id: string) => void
  /** Absent when the person may only look. */
  readonly onOrder?: ((slides: ReadonlyArray<SlideView>) => void) | undefined
}) => {
  const list = useRef<HTMLOListElement>(null)
  const refocus = useRef<string | null>(null)
  const [dragged, setDragged] = useState<string | null>(null)
  const [preview, setPreview] = useState<ReadonlyArray<SlideView> | null>(null)
  const [said, setSaid] = useState("")
  const shown = preview ?? slides

  useEffect(() => {
    // Moving a node in the page takes the focus away from it.
    if (refocus.current !== null) focusOn(list.current, refocus.current)
    refocus.current = null
  })

  const onKeyDown = (e: KeyboardEvent, index: number) => {
    const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0
    const slide = slides[index]
    const target = slides[index + step]
    if (step === 0 || slide === undefined) return
    e.preventDefault()
    if (target === undefined) return
    if (!e.altKey) {
      onPick(target.id)
      focusOn(list.current, target.id)
    } else if (onOrder !== undefined) {
      refocus.current = slide.id
      onOrder(move(slides, index, index + step))
      setSaid(t("{title}: position {n} of {total}", { title: slide.title, n: index + step + 1, total: slides.length }))
    }
  }
  const over = (id: string) => {
    const from = shown.findIndex((s) => s.id === dragged)
    const to = shown.findIndex((s) => s.id === id)
    if (from >= 0 && to >= 0 && from !== to) setPreview(move(shown, from, to))
  }
  const release = () => {
    setDragged(null)
    setPreview(null)
  }

  return (
    <>
      <ol ref={list} className="slides">
        {shown.map((slide, i) => (
          <li
            key={slide.id}
            className={slide.id === dragged ? "dragged" : ""}
            draggable={onOrder !== undefined}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move"
              e.dataTransfer.setData("text/plain", slide.title)
              setDragged(slide.id)
            }}
            onDragOver={(e) => {
              if (dragged === null) return
              e.preventDefault()
              over(slide.id)
            }}
            onDrop={(e) => {
              e.preventDefault()
              if (preview !== null) onOrder?.(preview)
              release()
            }}
            onDragEnd={release}
          >
            <span className="slides-number">{i + 1}</span>
            <button
              type="button"
              data-slide={slide.id}
              aria-current={slide.id === current ? "true" : undefined}
              aria-keyshortcuts={onOrder === undefined ? undefined : "Alt+ArrowUp Alt+ArrowDown"}
              onClick={() => onPick(slide.id)}
              onKeyDown={(e) => onKeyDown(e, i)}
            >
              <span className="slides-thumb"><Slide slide={slide} show={show} /></span>
              {slide.title}
            </button>
          </li>
        ))}
      </ol>
      <p className="sr" role="status">{said}</p>
    </>
  )
}
