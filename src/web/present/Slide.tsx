import { type CSSProperties, type PointerEventHandler, useEffect, useRef, useState } from "react"
import type { SlideView } from "./deck.ts"
import { copyOf, Painter, type Scene } from "./picture.ts"

export interface Show {
  readonly painter: Painter
  readonly scene: Scene
}
/** The painter keeps its pictures as long as the page is open. */
export const useShow = (scene: Scene): Show => {
  const [painter] = useState(() => new Painter())
  return { painter, scene }
}

const still = window.matchMedia("(prefers-reduced-motion: reduce)")
const FADE = { duration: 260, easing: "ease-out" }

const put = (host: HTMLElement, svg: SVGSVGElement, animate: boolean) => {
  const before = Array.from(host.children)
  host.append(svg)
  if (!animate || still.matches) {
    for (const old of before) old.remove()
    return
  }
  svg.animate([{ opacity: 0, transform: "translateX(2%)" }, { opacity: 1, transform: "none" }], FADE)
  for (const old of before) {
    old.animate([{ opacity: 1 }, { opacity: 0 }], { ...FADE, fill: "forwards" }).onfinish = () => old.remove()
  }
}

interface Point {
  readonly x: number
  readonly y: number
}

/** One slide in a 16:9 box, on the background of the drawing. */
export const Slide = ({ animate = false, dot = null, onPoint, show, slide }: {
  readonly slide: SlideView
  readonly show: Show
  readonly animate?: boolean
  /** The laser of the presenter, in drawing coordinates. */
  readonly dot?: Point | null
  /** Called with the place under the mouse, in drawing coordinates, then null when it leaves. */
  readonly onPoint?: (point: Point | null) => void
}) => {
  const { painter, scene } = show
  const host = useRef<HTMLDivElement>(null)
  const shown = useRef<{ readonly id: string; readonly master: SVGSVGElement } | null>(null)
  useEffect(() => {
    let gone = false
    painter.picture(slide, scene).then(
      (master) => {
        const before = shown.current
        if (gone || host.current === null || before?.master === master) return
        shown.current = { id: slide.id, master }
        put(host.current, copyOf(master), animate && before !== null && before.id !== slide.id)
      },
      (error) => console.error("A slide could not be drawn", error)
    )
    return () => {
      gone = true
    }
  }, [animate, painter, scene, slide])

  const { box } = slide
  const point: PointerEventHandler = (e) => {
    const area = e.currentTarget.getBoundingClientRect()
    onPoint?.({
      x: box.x + ((e.clientX - area.left) / area.width) * box.width,
      y: box.y + ((e.clientY - area.top) / area.height) * box.height
    })
  }
  const leave = () => onPoint?.(null)
  return (
    <div className="slide" style={{ background: scene.background, "--ratio": box.width / box.height } as CSSProperties} role="img" aria-label={slide.title}>
      {/* Links and embedded pages of the drawing are only pictures here. */}
      <div ref={host} className="slide-art" inert />
      <div
        className={`slide-over ${onPoint === undefined ? "" : "pointing"}`}
        onPointerMove={onPoint && point}
        onPointerDown={onPoint && point}
        onPointerLeave={onPoint && leave}
        onPointerCancel={onPoint && leave}
      >
        {dot !== null && (
          <span
            className="laser"
            style={{ left: `${((dot.x - box.x) / box.width) * 100}%`, top: `${((dot.y - box.y) / box.height) * 100}%` }}
          />
        )}
      </div>
    </div>
  )
}
