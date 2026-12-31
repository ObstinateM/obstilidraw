import { describe, expect, it } from "vitest"
import { type Deck, type Element, emptyDeck } from "../src/shared/Domain.ts"
import { contentOf, move, savedSlides, slideAt, slidesOf, WHOLE } from "../src/web/present/deck.ts"

const element = (id: string, type: string, x: number, y: number, width: number, height: number, more: object = {}): Element => ({
  id, type, x, y, width, height, version: 1, versionNonce: 1, isDeleted: false, ...more
})
const frame = (id: string, x: number, y: number, more: object = {}) => element(id, "frame", x, y, 160, 90, { name: null, ...more })
const deck = (...slides: Deck["slides"]): Deck => ({ ...emptyDeck, slides })
const ids = (d: Deck, elements: ReadonlyArray<Element>) => slidesOf(d, elements).map((s) => s.id)

describe("slidesOf", () => {
  it("reads new frames line by line, even when a line is not perfectly straight", () => {
    const frames = [frame("d", 200, 300), frame("b", 200, -12), frame("c", 0, 310), frame("a", 0, 0)]
    expect(ids(emptyDeck, frames)).toEqual(["a", "b", "c", "d"])
  })
  it("keeps the saved order and notes, drops the frames that are gone and appends the new ones", () => {
    const saved = deck({ frameId: "b", notes: "Saluer" }, { frameId: "gone", notes: "Perdu" }, { frameId: "a", notes: "" })
    const frames = [frame("a", 0, 0), frame("b", 200, 0), frame("new", 400, 0), frame("gone", 600, 0, { isDeleted: true })]
    const slides = slidesOf(saved, frames)
    expect(savedSlides(slides)).toEqual([
      { frameId: "b", notes: "Saluer" }, { frameId: "a", notes: "" }, { frameId: "new", notes: "" }
    ])
  })
  it("names a frame after its place in the drawing, so that sorting the slides does not rename them", () => {
    const frames = [frame("a", 0, 0), frame("b", 200, 0, { name: "  " }), frame("c", 400, 0, { name: "Prêt" })]
    const titles = slidesOf(deck({ frameId: "c", notes: "" }, { frameId: "b", notes: "" }), frames).map((s) => s.title)
    expect(titles).toEqual(["Prêt", "Frame 2", "Frame 1"])
  })
  it("shows a slide once when it was saved twice", () => {
    expect(ids(deck({ frameId: "a", notes: "1" }, { frameId: "a", notes: "2" }), [frame("a", 0, 0)])).toEqual(["a"])
  })
  it("shows the whole drawing when there is no frame", () => {
    const [slide, ...rest] = slidesOf(deck({ frameId: WHOLE, notes: "Tout" }), [element("r", "rectangle", 100, 100, 200, 50)])
    expect(rest).toEqual([])
    expect(slide).toMatchObject({ id: WHOLE, notes: "Tout", box: { x: 60, y: 60, width: 280, height: 130 } })
  })
  it("has something to show for an empty drawing", () => {
    expect(slidesOf(emptyDeck, [])[0]?.box).toEqual({ x: 0, y: 0, width: 1600, height: 900 })
  })
})

describe("move", () => {
  it("moves in both directions and stops at the ends", () => {
    expect(move(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"])
    expect(move(["a", "b", "c"], 2, 1)).toEqual(["a", "c", "b"])
    expect(move(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"])
    expect(move(["a", "b", "c"], 2, 3)).toEqual(["a", "b", "c"])
  })
})

describe("contentOf", () => {
  const big = element("big", "frame", 0, 0, 1000, 500, { name: "Vue" })
  const inner = frame("inner", 100, 100)
  const far = frame("far", 1100, 0)
  const elements = [
    big, inner, far,
    element("own", "rectangle", 500, 300, 50, 50, { frameId: "big" }),
    element("nested", "rectangle", 120, 120, 50, 50, { frameId: "inner" }),
    element("loose", "rectangle", 990, 0, 50, 50, { frameId: null }),
    element("cropped", "rectangle", 900, 0, 300, 50, { frameId: "far" }),
    element("away", "rectangle", 3000, 0, 50, 50, { frameId: null })
  ]
  const seen = (id: string) => contentOf(slidesOf(emptyDeck, elements).find((s) => s.id === id)!, elements)

  it("takes what the frame shows, nested frames included, not what another frame crops", () => {
    expect(seen("big").map((e) => e.id)).toEqual(["own", "nested", "loose"])
    expect(seen("inner").map((e) => e.id)).toEqual(["nested"])
  })
  it("frees the elements from their frame without touching the originals", () => {
    expect(seen("big").every((e) => e["frameId"] === null)).toBe(true)
    expect(elements.find((e) => e.id === "nested")?.["frameId"]).toBe("inner")
  })
})

describe("slideAt", () => {
  const slides = slidesOf(emptyDeck, [frame("a", 0, 0), frame("b", 200, 0), frame("c", 400, 0)])
  it("trusts the place on the drawing before the number", () => {
    expect(slideAt(slides, 1, { x: 400, y: 0, width: 160, height: 90 })?.id).toBe("c")
    expect(slideAt(slides, 1, { x: 7, y: 7, width: 1, height: 1 })?.id).toBe("b")
    expect(slideAt(slides, 0, null)?.id).toBe("a")
    expect(slideAt(slides, 9, null)?.id).toBe("c")
  })
})
