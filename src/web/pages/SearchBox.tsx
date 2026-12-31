import { useNavigate, useSearch } from "@tanstack/react-router"
import { useEffect, useRef, useState } from "react"
import { t } from "../i18n.ts"
import { Field } from "../ui.tsx"

/** The address holds the search, so the box follows it when it changes from elsewhere. */
export const SearchBox = ({ onEnter }: { readonly onEnter?: () => void }) => {
  const search = useSearch({ strict: false })
  const { q = "" } = search
  const navigate = useNavigate()
  const [value, setValue] = useState(q)
  const sent = useRef(q)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => {
    if (q === sent.current) return
    sent.current = q
    clearTimeout(timer.current)
    setValue(q)
  }, [q])
  useEffect(() => () => clearTimeout(timer.current), [])

  const go = (text: string) => {
    clearTimeout(timer.current)
    const next = text.trim()
    const searching = window.location.pathname === "/search"
    if (next === sent.current && (searching || next === "")) return
    if (next === "" && !searching) return
    sent.current = next
    void navigate({
      to: "/search",
      search: { ...(searching ? search : {}), q: next === "" ? undefined : next },
      replace: searching
    })
  }

  return (
    <form
      role="search"
      onSubmit={(e) => {
        e.preventDefault()
        go(value)
        onEnter?.()
      }}
    >
      <Field
        label={t("Search in titles, drawings and comments")}
        hidden
        icon="search"
        type="search"
        shortcut="/"
        placeholder={t("Search")}
        value={value}
        onChange={(e) => {
          const text = e.target.value
          setValue(text)
          clearTimeout(timer.current)
          timer.current = setTimeout(() => go(text), 300)
        }}
      />
    </form>
  )
}
