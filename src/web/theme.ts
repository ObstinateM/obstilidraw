import { useSyncExternalStore } from "react"

export type Theme = "light" | "dark"
const KEY = "obstilidraw-theme"
const listeners = new Set<() => void>()
const read = (): Theme => (document.documentElement.dataset["theme"] === "dark" ? "dark" : "light")

export const setTheme = (theme: Theme) => {
  if (theme === read()) return
  document.documentElement.dataset["theme"] = theme
  localStorage.setItem(KEY, theme)
  for (const f of listeners) f()
}
export const useTheme = (): Theme =>
  useSyncExternalStore((f) => {
    listeners.add(f)
    return () => listeners.delete(f)
  }, read)
