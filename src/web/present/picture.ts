import type { ExcalidrawFrameLikeElement } from "@excalidraw/excalidraw/element/types"
import type { BinaryFileData } from "@excalidraw/excalidraw/types"
import type { Element } from "../../shared/Domain.ts"
import type { Box } from "../../shared/elements.ts"
import { loadFonts, toExcalidraw } from "../editor/excalidraw.ts"
import { contentOf, type SlideView } from "./deck.ts"

export interface Scene {
  readonly elements: ReadonlyArray<Element>
  readonly background: string
  readonly files: Readonly<Record<string, BinaryFileData>>
}

/** What the export crops to. Made up rather than taken from the drawing, so that a drawing without frames works the same way. */
const cropTo = (box: Box) =>
  ({ id: "slide", type: "frame", ...box, angle: 0, strokeWidth: 1, version: 1, versionNonce: 1, isDeleted: false }) as unknown as ExcalidrawFrameLikeElement

/** Excalidraw only loads the fonts of a drawing when it paints it on a canvas; its SVG export expects them to be there. */
const loadTextFonts = async (content: ReadonlyArray<Element>) => {
  await loadFonts()
  const texts = content.filter((e) => e.type === "text")
  if (texts.length === 0) return
  const { exportScene } = await import("@excalidraw/excalidraw")
  await exportScene({ type: "canvas", data: { elements: toExcalidraw(texts) as never, files: null }, config: { maxWidthOrHeight: 1, padding: 0 } })
}

const draw = async (content: ReadonlyArray<Element>, box: Box, scene: Scene): Promise<SVGSVGElement> => {
  const { exportScene } = await import("@excalidraw/excalidraw")
  await loadTextFonts(content)
  const svg = await exportScene({
    type: "svg",
    data: { elements: toExcalidraw(content) as never, files: scene.files },
    config: { canvasBackgroundColor: false, exportingFrame: cropTo(box) as never, padding: 0, skipInliningFonts: true }
  })
  svg.removeAttribute("width")
  svg.removeAttribute("height")
  return svg
}

let copies = 0
/**
 * A copy to insert in the page. Several pictures of the same drawing live in
 * one document, and their inner references must not lead from one to another.
 */
export const copyOf = (master: SVGSVGElement): SVGSVGElement => {
  const svg = master.cloneNode(true) as SVGSVGElement
  const prefix = `p${++copies}-`
  for (const node of svg.querySelectorAll("*")) {
    for (const a of Array.from(node.attributes)) {
      if (a.name === "id") a.value = prefix + a.value
      else if (a.localName === "href" && a.value.startsWith("#")) a.value = `#${prefix}${a.value.slice(1)}`
      else if (a.value.includes("url(#")) a.value = a.value.replaceAll("url(#", `url(#${prefix}`)
    }
  }
  return svg
}

/** Draws the slides of one drawing, and draws one again only when something in it changed. */
export class Painter {
  private readonly done = new Map<string, { readonly key: string; readonly svg: Promise<SVGSVGElement> }>()

  picture(slide: SlideView, scene: Scene): Promise<SVGSVGElement> {
    const content = contentOf(slide, scene.elements)
    const { x, y, width, height } = slide.box
    const key = [
      scene.background, x, y, width, height,
      ...content.map((e) => `${e.id}:${e.version}:${e.versionNonce}:${scene.files[String(e["fileId"])] === undefined ? 0 : 1}`)
    ].join(" ")
    const known = this.done.get(slide.id)
    if (known?.key === key) return known.svg
    const svg = draw(content, slide.box, scene)
    this.done.set(slide.id, { key, svg })
    // A failure is not worth remembering: a font or a chunk may load the next time.
    svg.catch(() => this.done.get(slide.id)?.key === key && this.done.delete(slide.id))
    return svg
  }
}

/** The picture of a slide as a file, as large as fits in `width` by `height` pixels. */
export const photo = async (
  slide: SlideView,
  scene: Scene,
  options: { readonly type: "image/png" | "image/jpeg"; readonly width: number; readonly height: number }
): Promise<Blob> => {
  const { exportScene } = await import("@excalidraw/excalidraw")
  const scale = Math.min(options.width / slide.box.width, options.height / slide.box.height)
  const data = { elements: toExcalidraw(contentOf(slide, scene.elements)) as never, files: scene.files }
  const config = { canvasBackgroundColor: scene.background, exportingFrame: cropTo(slide.box) as never, padding: 0, scale }
  return options.type === "image/jpeg"
    ? exportScene({ type: "jpeg", data, config: { ...config, quality: 0.95 } })
    : exportScene({ type: "png", data, config })
}
