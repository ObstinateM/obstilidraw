import type { Deck, Element, Slide } from "../../shared/Domain.ts"
import { alive, type Box, bounds, boxOf } from "../../shared/elements.ts"
import { t } from "../i18n.ts"

export interface SlideView {
  /** Id of the frame, or WHOLE. */
  readonly id: string
  readonly title: string
  readonly notes: string
  /** The part of the drawing the slide shows, in drawing coordinates. */
  readonly box: Box
}

/** Stands for the whole drawing when it has no frame. */
export const WHOLE = "drawing"
const MARGIN = 40
/** Strokes and curves reach a little further than the box of their element. */
const STROKE = 20

export const framesOf = (elements: ReadonlyArray<Element>): Array<Element> =>
  alive(elements).filter((e) => e.type === "frame" && e.width > 0 && e.height > 0)

/** Line by line, then left to right. Frames that start in the upper half of the first one of a line belong to it. */
const readingOrder = (frames: ReadonlyArray<Element>): Array<Element> => {
  const rows: Array<Array<Element>> = []
  for (const f of [...frames].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.at(-1)
    const first = row?.[0]
    if (row !== undefined && first !== undefined && f.y < first.y + first.height / 2) row.push(f)
    else rows.push([f])
  }
  return rows.flatMap((row) => row.sort((a, b) => a.x - b.x || a.y - b.y))
}

const wholeBox = (elements: ReadonlyArray<Element>): Box => {
  const box = bounds(alive(elements))
  if (box === null) return { x: 0, y: 0, width: 1600, height: 900 }
  return { x: box.x - MARGIN, y: box.y - MARGIN, width: box.width + 2 * MARGIN, height: box.height + 2 * MARGIN }
}

/** The slides to show: the saved order and notes, without the frames that are gone, then the new frames. */
export const slidesOf = (deck: Deck, elements: ReadonlyArray<Element>): Array<SlideView> => {
  const saved = new Map(deck.slides.map((s) => [s.frameId, s.notes]))
  const frames = readingOrder(framesOf(elements))
  if (frames.length === 0) {
    return [{ id: WHOLE, title: t("Whole drawing"), notes: saved.get(WHOLE) ?? "", box: wholeBox(elements) }]
  }
  const views = new Map(frames.map((f, i): [string, SlideView] => {
    const name = typeof f["name"] === "string" ? f["name"].trim() : ""
    return [f.id, {
      id: f.id,
      title: name === "" ? t("Frame {n}", { n: i + 1 }) : name,
      notes: saved.get(f.id) ?? "",
      box: { x: f.x, y: f.y, width: f.width, height: f.height }
    }]
  }))
  return Array.from(new Set([...saved.keys(), ...views.keys()])).flatMap((id) => views.get(id) ?? [])
}

export const savedSlides = (slides: ReadonlyArray<SlideView>): Array<Slide> =>
  slides.map((s) => ({ frameId: s.id, notes: s.notes }))

export const move = <A>(list: ReadonlyArray<A>, from: number, to: number): Array<A> => {
  const next = [...list]
  next.splice(Math.max(0, Math.min(list.length - 1, to)), 0, ...next.splice(from, 1))
  return next
}

const overlap = (a: Box, b: Box, margin = 0) =>
  a.x - margin < b.x + b.width && a.x + a.width + margin > b.x && a.y - margin < b.y + b.height && a.y + a.height + margin > b.y

/**
 * The elements seen through the box of a slide. A frame crops its own content,
 * so what sticks out of a frame placed elsewhere stays out. The elements come
 * back free of their frame, or the export would drop those of a frame drawn
 * inside this one.
 */
export const contentOf = (slide: SlideView, elements: ReadonlyArray<Element>): Array<Element> => {
  const frames = new Map(framesOf(elements).map((f) => [f.id, boxOf(f)]))
  return alive(elements).flatMap((e) => {
    if (e.type === "frame" || !overlap(boxOf(e), slide.box, STROKE)) return []
    const owner = typeof e["frameId"] === "string" ? frames.get(e["frameId"]) : undefined
    if (owner !== undefined && !overlap(owner, slide.box)) return []
    return [{ ...e, frameId: null }]
  })
}

/** The slide a presenter is on. The numbers may be out of step for a moment after an edit; the place is not. */
export const slideAt = (slides: ReadonlyArray<SlideView>, index: number, view: Box | null): SlideView | undefined => {
  const same = (s: SlideView | undefined) =>
    s !== undefined && view !== null && s.box.x === view.x && s.box.y === view.y && s.box.width === view.width && s.box.height === view.height
  const there = slides[index]
  return same(there) ? there : (slides.find(same) ?? there ?? slides.at(-1))
}
