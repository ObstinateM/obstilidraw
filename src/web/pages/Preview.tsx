import { useQuery } from "@tanstack/react-query"
import type { Element } from "../../shared/Domain.ts"
import { loadFonts, toExcalidraw } from "../editor/excalidraw.ts"
import { useTheme } from "../theme.ts"

type Raw = ReadonlyArray<Readonly<Record<string, unknown>>>

/** What a library file holds may miss fields that newer versions of the editor expect. */
export const repaired = async (elements: Raw): Promise<ReadonlyArray<Element>> => {
  const { restoreElements } = await import("@excalidraw/excalidraw")
  return restoreElements(toExcalidraw(elements as ReadonlyArray<Element>), null) as unknown as ReadonlyArray<Element>
}

const draw = async (elements: Raw, dark: boolean): Promise<string> => {
  const { exportToSvg } = await import("@excalidraw/excalidraw")
  await loadFonts()
  const svg = await exportToSvg({
    elements: toExcalidraw(await repaired(elements)),
    appState: { exportBackground: false, exportWithDarkMode: dark },
    files: null,
    exportPadding: 6
  })
  // Shapes come from other people: inside an image, nothing they contain can run or link anywhere.
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.outerHTML)}`
}

/** Draws elements in the browser. `id` must change when the elements do. */
export const Preview = ({ id, elements, alt = "" }: { readonly id: string; readonly elements: Raw; readonly alt?: string }) => {
  const dark = useTheme() === "dark"
  const { data } = useQuery({ queryKey: ["preview", id, dark], queryFn: () => draw(elements, dark), staleTime: Infinity, retry: false })
  return <span className="preview">{data !== undefined && <img src={data} alt={alt} />}</span>
}
