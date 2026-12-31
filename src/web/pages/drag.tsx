import { type DragEvent, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react"
import { createPortal } from "react-dom"
import { allows, type Collection, type DrawingSummary } from "../../shared/Domain.ts"
import { Icon } from "../icons.tsx"

/** Tells a card on the move from a file: pages also take files. */
const TYPE = "application/x-obstilidraw-drawing"

interface Dragged {
  readonly drawing: DrawingSummary
  readonly picture: string | null
  /** Where the picture was when it was taken. */
  readonly from: DOMRect
  /** Over a collection that takes it. */
  readonly over: boolean
  /** Where it goes once let go: into a collection, or back to its card. */
  readonly to: DOMRect | null
}
let now: Dragged | null = null
const listeners = new Set<() => void>()
const set = (next: Dragged | null) => {
  now = next
  for (const f of listeners) f()
}
const useNow = () =>
  useSyncExternalStore((f) => {
    listeners.add(f)
    return () => listeners.delete(f)
  }, () => now)

/** The drawing in the hand of the person, if any. */
export const useDragged = (): DrawingSummary | null => {
  const at = useNow()
  return at === null || at.to !== null ? null : at.drawing
}

// The browser would show the whole card under the pointer, and hide where it can go.
const nothing = new Image()
nothing.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"

export const take = (e: DragEvent<HTMLElement>, drawing: DrawingSummary) => {
  // A dialog opened by the card is inside it for React, not on the page.
  if (!(e.target instanceof Node && e.currentTarget.contains(e.target))) return
  e.dataTransfer.setData(TYPE, drawing.id)
  e.dataTransfer.effectAllowed = "move"
  e.dataTransfer.setDragImage(nothing, 0, 0)
  const sheet = e.currentTarget.querySelector(".sheet") ?? e.currentTarget
  set({ drawing, picture: sheet.querySelector("img")?.src ?? null, from: sheet.getBoundingClientRect(), over: false, to: null })
}
const release = (to: DOMRect) => {
  if (now !== null && now.to === null) set({ ...now, over: false, to })
}
export const letGo = () => {
  if (now !== null) release(now.from)
}

/** Only whoever manages a workspace may give its drawings to another one. */
export const takes = (c: Collection, drawing: DrawingSummary) =>
  c.id !== drawing.collectionId && allows(c.access, "edit") && (allows(drawing.workspaceAccess, "manage") || c.workspace.id === drawing.workspace.id)

/** What makes an element a place where a drawing can be put. */
export const dropOn = (accepts: boolean, setOver: (over: boolean) => void, put: (drawing: DrawingSummary) => void) => {
  const over = (is: boolean) => {
    setOver(is)
    if (now !== null && now.to === null && now.over !== is) set({ ...now, over: is })
  }
  const aim = (e: DragEvent) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = "move"
    over(true)
  }
  return accepts
    ? {
      onDragEnter: aim,
      onDragOver: aim,
      onDragLeave: (e: DragEvent) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) over(false)
      },
      onDrop: (e: DragEvent) => {
        e.preventDefault()
        setOver(false)
        if (now === null) return
        const { drawing } = now
        release(e.currentTarget.getBoundingClientRect())
        put(drawing)
      }
    }
    : {}
}

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches
const TIME = { easing: "cubic-bezier(.2, .8, .2, 1)", fill: "both" } as const

/** The drawing made small, beside the pointer: what one holds, and what is under it, both in sight. */
const Chip = ({ drawing, from, over, picture, to }: Dragged) => {
  const place = useRef<HTMLDivElement>(null)
  const chip = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const follow = (e: globalThis.DragEvent) => {
      if (place.current === null || now?.to != null || (e.clientX === 0 && e.clientY === 0)) return
      const first = place.current.style.translate === ""
      place.current.style.translate = `${e.clientX}px ${e.clientY}px`
      if (!first || chip.current === null || still()) return
      // It shrinks from the picture of the card into the hand.
      const own = chip.current.getBoundingClientRect()
      chip.current.animate(
        [{ transform: `translate(${from.x - own.x}px, ${from.y - own.y}px) scale(${from.width / own.width})`, opacity: 0.5 }, { transform: "none", opacity: 1 }],
        { ...TIME, fill: "none", duration: 260 }
      )
    }
    document.addEventListener("dragover", follow, true)
    return () => document.removeEventListener("dragover", follow, true)
  }, [from])
  useLayoutEffect(() => {
    if (to === null) return
    if (chip.current === null || still()) return set(null)
    const own = chip.current.getBoundingClientRect()
    const x = to.x + to.width / 2 - own.x - own.width / 2
    const y = to.y + to.height / 2 - own.y - own.height / 2
    const end = chip.current.animate([{ transform: `translate(${x}px, ${y}px) scale(.3)`, opacity: 0 }], { ...TIME, duration: 240 })
    end.onfinish = () => set(null)
    return () => end.cancel()
  }, [to])
  return (
    <div ref={place} className="drag" aria-hidden="true">
      <div ref={chip} className={`drag-chip ${over ? "aimed" : ""}`}>
        <span className="drag-picture">{picture === null ? <Icon name="pen" /> : <img src={picture} alt="" />}</span>
        <strong className="clip">{drawing.title}</strong>
      </div>
    </div>
  )
}
export const DragChip = () => {
  const at = useNow()
  return at === null ? null : createPortal(<Chip key={at.drawing.id} {...at} />, document.body)
}
