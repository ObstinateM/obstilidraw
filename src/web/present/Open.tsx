import { useQuery } from "@tanstack/react-query"
import { type ReactNode, useEffect, useEffectEvent, useMemo, useState } from "react"
import type { Drawing } from "../../shared/Domain.ts"
import { fileIds } from "../../shared/elements.ts"
import { openDrawing } from "../editor/EditorPage.tsx"
import { fetchFiles, filesRecord } from "../editor/excalidraw.ts"
import { Session } from "../editor/session.ts"
import { client } from "../queries.ts"
import { Empty, Loading } from "../ui.tsx"
import type { Scene } from "./picture.ts"
import "./present.css"

export interface Opened {
  readonly drawing: Drawing
  readonly session: Session
}

export const drawingKey = (id: string) => ["presentation", id]

/** Opens a drawing and joins its room, for as long as the page shows it. */
export const Open = ({ children, guestName = null, id }: {
  readonly id: string
  readonly guestName?: string | null
  readonly children: (opened: Opened) => ReactNode
}) => {
  const query = useQuery({ queryKey: drawingKey(id), queryFn: () => openDrawing(id), gcTime: 0, retry: false })
  const [session, setSession] = useState<Session | null>(null)
  const opened = query.data
  const ready = opened !== undefined
  // Read once: later answers only bring the title and the deck, the session has the elements.
  const start = useEffectEvent((drawingId: string, name: string | null) => new Session({
    id: drawingId,
    guestName: name,
    elements: opened?.drawing.elements ?? [],
    appState: opened?.drawing.appState ?? {},
    pending: opened?.pending ?? []
  }))
  useEffect(() => {
    if (!ready) return
    const joined = start(id, guestName)
    const stop = joined.on({
      changed: (what) => {
        if (what === "deck" || what === "title") void client.invalidateQueries({ queryKey: drawingKey(id) })
      }
    })
    joined.connect()
    setSession(joined)
    return () => {
      stop()
      joined.close()
      setSession(null)
    }
  }, [id, guestName, ready])

  if (opened !== undefined && session !== null && session.id === id) return children({ drawing: opened.drawing, session })
  return query.isError ? <Empty title={query.error.message} /> : <Loading wide />
}

const REDRAW_EVERY = 80
const RETRY = 2_000

const read = (session: Session) => {
  const color = session.appState["viewBackgroundColor"]
  return { elements: session.sorted(), background: typeof color === "string" && color !== "transparent" ? color : "#ffffff" }
}

/** The drawing as it is now, with the edits of everybody and the images they need. */
export const useScene = (session: Session): Scene => {
  const [now, setNow] = useState(() => read(session))
  const [files, setFiles] = useState<Scene["files"]>({})
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const later = () => {
      timer ??= setTimeout(() => {
        timer = undefined
        setNow(read(session))
      }, REDRAW_EVERY)
    }
    const stop = session.on({ elements: later, appState: later })
    return () => {
      stop()
      clearTimeout(timer)
    }
  }, [session])

  const missing = Array.from(fileIds(now.elements)).filter((f) => files[f] === undefined).join(" ")
  useEffect(() => {
    if (missing === "") return
    let timer: ReturnType<typeof setTimeout> | undefined
    let gone = false
    let tries = 0
    // An image may still be on its way from the browser that added it.
    const load = async () => {
      const found = await fetchFiles(session.id, missing.split(" "))
      if (gone) return
      if (found.length > 0) setFiles((all) => ({ ...all, ...filesRecord(found) }))
      else if (++tries < 6) timer = setTimeout(load, RETRY * tries)
    }
    void load()
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [session, missing])
  return useMemo(() => ({ ...now, files }), [now, files])
}
