import { LOCALE } from "../i18n.ts"
import type { SlideView } from "./deck.ts"
import { photo, type Scene } from "./picture.ts"

type Step = (done: number) => void

const fit = (slide: SlideView, width: number, height: number) => {
  const scale = Math.min(width / slide.box.width, height / slide.box.height)
  const w = slide.box.width * scale
  const h = slide.box.height * scale
  return { x: (width - w) / 2, y: (height - h) / 2, w, h }
}

/** Whatever way the colour is written, as six hexadecimal digits. */
const hex = (color: string): string => {
  const pen = document.createElement("canvas").getContext("2d")!
  pen.fillStyle = "#ffffff"
  pen.fillStyle = color
  return /^#[0-9a-f]{6}$/.test(pen.fillStyle) ? pen.fillStyle.slice(1) : "ffffff"
}

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })

const PIXELS = { width: 2560, height: 1440 }

export const toPdf = async (title: string, slides: ReadonlyArray<SlideView>, scene: Scene, step: Step): Promise<Blob> => {
  const { jsPDF } = await import("jspdf")
  const [width, height] = [960, 540]
  const pdf = new jsPDF({ orientation: "landscape", unit: "pt", format: [width, height], compress: true })
  pdf.setProperties({ title })
  for (const [i, slide] of slides.entries()) {
    step(i + 1)
    if (i > 0) pdf.addPage([width, height], "landscape")
    pdf.setFillColor(`#${hex(scene.background)}`)
    pdf.rect(0, 0, width, height, "F")
    const { x, y, w, h } = fit(slide, width, height)
    const image = await photo(slide, scene, { type: "image/jpeg", ...PIXELS })
    pdf.addImage(new Uint8Array(await image.arrayBuffer()), "JPEG", x, y, w, h)
  }
  return pdf.output("blob")
}

const NEW_PARAGRAPH = `</a:t></a:r></a:p><a:p><a:r><a:rPr lang="${LOCALE}"/><a:t>`
/** PptxGenJS leaves the line breaks of the notes inside one run of text. The format wants a paragraph for each line. */
const withParagraphs = async (pptx: ArrayBuffer): Promise<Blob> => {
  const { strFromU8, strToU8, unzipSync, zipSync } = await import("fflate")
  const parts = unzipSync(new Uint8Array(pptx))
  for (const [name, part] of Object.entries(parts)) {
    if (!/^ppt\/notesSlides\/[^/]+\.xml$/.test(name)) continue
    parts[name] = strToU8(strFromU8(part).replace(/<a:t>[^<]*<\/a:t>/g, (text) => text.replace(/[\r\n]*\n/g, NEW_PARAGRAPH)))
  }
  return new Blob([zipSync(parts)], { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" })
}

export const toPptx = async (title: string, slides: ReadonlyArray<SlideView>, scene: Scene, step: Step): Promise<Blob> => {
  const { default: PptxGenJS } = await import("pptxgenjs")
  const [width, height] = [40 / 3, 7.5]
  const pptx = new PptxGenJS()
  pptx.title = title
  pptx.defineLayout({ name: "Obstilidraw", width, height })
  pptx.layout = "Obstilidraw"
  for (const [i, slide] of slides.entries()) {
    step(i + 1)
    const page = pptx.addSlide()
    page.background = { color: hex(scene.background) }
    const image = await photo(slide, scene, { type: "image/png", ...PIXELS })
    page.addImage({ data: await dataUrl(image), altText: slide.title, ...fit(slide, width, height) })
    if (slide.notes.trim() !== "") page.addNotes(slide.notes)
  }
  return withParagraphs((await pptx.write({ outputType: "arraybuffer" })) as ArrayBuffer)
}
