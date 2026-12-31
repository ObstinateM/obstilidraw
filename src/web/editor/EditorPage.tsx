import { useQuery } from "@tanstack/react-query"
import { getRouteApi } from "@tanstack/react-router"
import { api, ApiError, run } from "../api.ts"
import { localDrawing } from "../offline.ts"
import { client, drawings, useMe } from "../queries.ts"
import { Empty, LinkButton, Loading } from "../ui.tsx"
import type { Drawing, Element } from "../../shared/Domain.ts"
import { mergeInto } from "../../shared/elements.ts"
import { t } from "../i18n.ts"
import { Editor } from "./Editor.tsx"

const route = getRouteApi("/signed-in/d/$id")

export interface Opened {
  readonly drawing: Drawing
  /** Elements edited on this device that the server has not confirmed. */
  readonly pending: ReadonlyArray<string>
  /** Made offline: the server has never heard of it. */
  readonly isNew: boolean
}

/** The drawing as the server knows it, plus what this device still has to send. Offline, the local copy alone. */
export const openDrawing = async (id: string): Promise<Opened> => {
  const local = await localDrawing(id)
  const offline = local === undefined
    ? null
    : { drawing: { ...local.drawing, elements: local.elements, appState: local.appState }, pending: local.pending, isNew: local.isNew }
  try {
    const drawing = await run(api.drawings.get({ params: { id } }))
    if (local === undefined || local.pending.length === 0) return { drawing, pending: [], isNew: false }
    const all = new Map<string, Element>(drawing.elements.map((e) => [e.id, e]))
    const mine = new Set(local.pending)
    const accepted = mergeInto(all, local.elements.filter((e) => mine.has(e.id)))
    return { drawing: { ...drawing, elements: Array.from(all.values()) }, pending: accepted.map((e) => e.id), isNew: false }
  } catch (error) {
    const missing = error instanceof ApiError && error.kind === "NotFound"
    if (offline !== null && (offline.isNew || (error instanceof ApiError && !missing && error.kind !== "Forbidden"))) return offline
    throw error
  }
}

export const EditorPage = () => {
  const { id } = route.useParams()
  const search = route.useSearch()
  const { user } = useMe()
  // Read once: from then on the session keeps the drawing up to date.
  const opened = useQuery({ queryKey: ["open", id], queryFn: () => openDrawing(id), gcTime: 0, staleTime: Infinity, retry: false })
  if (opened.isPending) {
    const known = client.getQueryData(drawings.queryKey)?.find((d) => d.id === id)
    return <Loading wide>{known === undefined ? undefined : <p className="muted">{t("Opening {title}", { title: known.title })}</p>}</Loading>
  }
  if (opened.isError) {
    return (
      <Empty title={opened.error.message}>
        <LinkButton to="/" kind="primary">{t("See my drawings")}</LinkButton>
      </Empty>
    )
  }
  return <Editor key={id} opened={opened.data} user={user} mode="full" startPanel={search.panel} thread={search.thread} element={search.element} />
}
