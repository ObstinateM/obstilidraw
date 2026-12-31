import { useEffect, useEffectEvent, useRef } from "react"

/** What the page of the presenter and the window they share tell each other. */
export type Word = "end" | { readonly key: string }

/** Between the windows of one browser, for one drawing. */
export const useWire = (id: string, onWord: (word: Word) => void) => {
  const wire = useRef<BroadcastChannel>(null)
  const hear = useEffectEvent(onWord)
  useEffect(() => {
    const channel = new BroadcastChannel(`obstilidraw-present-${id}`)
    channel.onmessage = (e: MessageEvent<Word>) => hear(e.data)
    wire.current = channel
    return () => channel.close()
  }, [id])
  return (word: Word) => wire.current?.postMessage(word)
}
