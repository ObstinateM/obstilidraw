import { useEffect } from "react"

/** Keeps the screen on. The browser drops the lock whenever the page is hidden. */
export const useAwake = (on: boolean) =>
  useEffect(() => {
    if (!on || !("wakeLock" in navigator)) return
    let lock: WakeLockSentinel | null = null
    let gone = false
    const ask = async () => {
      if (document.visibilityState !== "visible") return
      try {
        const got = await navigator.wakeLock.request("screen")
        if (gone) await got.release()
        else lock = got
      } catch {
        // Refused, on a low battery for instance: the presentation goes on without it.
      }
    }
    void ask()
    document.addEventListener("visibilitychange", ask)
    return () => {
      gone = true
      document.removeEventListener("visibilitychange", ask)
      void lock?.release()
    }
  }, [on])
