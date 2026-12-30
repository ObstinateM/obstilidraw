import { Effect } from "effect"
import { FetchHttpClient } from "effect/http"
import { useCallback, useEffect, useRef, useState } from "react"
import type { Deck, Drawing } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { client } from "../queries.ts"
import { useSay } from "../ui.tsx"
import type { Opened } from "../editor/EditorPage.tsx"
import { drawingKey } from "./Open.tsx"

const SAVE_AFTER = 600

/** The deck being edited: changed on screen at once, saved a moment later and before leaving. */
export const useDeck = (drawing: Drawing): readonly [Deck, (change: Partial<Deck>) => void] => {
  const { id } = drawing
  const say = useSay()
  const [draft, setDraft] = useState<Deck | null>(null)
  const unsaved = useRef<Deck | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const deck = draft ?? drawing.deck

  const save = useCallback(async (leaving = false) => {
    clearTimeout(timer.current)
    const next = unsaved.current
    if (next === null) return
    unsaved.current = null
    try {
      const call = api.drawings.deck({ params: { id }, payload: next })
      // The browser drops the calls of a page that closes, unless they are marked to outlive it.
      await run(leaving ? call.pipe(Effect.provideService(FetchHttpClient.RequestInit, { keepalive: true })) : call)
      client.setQueryData<Opened>(drawingKey(id), (old) => old && { ...old, drawing: { ...old.drawing, deck: next } })
      setDraft((now) => (now === next ? null : now))
    } catch (error) {
      unsaved.current ??= next
      say.error(error)
    }
  }, [id, say])

  useEffect(() => {
    const leave = () => void save(true)
    window.addEventListener("pagehide", leave)
    return () => {
      window.removeEventListener("pagehide", leave)
      void save()
    }
  }, [save])

  const change = (part: Partial<Deck>) => {
    const next = { ...deck, ...part }
    unsaved.current = next
    setDraft(next)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => void save(), SAVE_AFTER)
  }
  return [deck, change]
}
