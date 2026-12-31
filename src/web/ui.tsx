import { Link, type LinkProps } from "@tanstack/react-router"
import {
  type ButtonHTMLAttributes, createContext, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes,
  useContext, useEffect, useId, useRef, useState
} from "react"
import { createPortal } from "react-dom"
import type { Person } from "../shared/Domain.ts"
import { Icon, type IconName } from "./icons.tsx"

type Kind = "primary" | "soft" | "ghost" | "danger"

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly kind?: Kind
  readonly icon?: IconName
  readonly busy?: boolean
}
/** Without children, give it an aria-label: it becomes a square icon button. */
export const Button = ({ kind = "soft", icon, busy = false, children, className = "", disabled, ...rest }: ButtonProps) => (
  <button
    type="button"
    {...rest}
    title={rest.title ?? (children === undefined ? rest["aria-label"] : undefined)}
    disabled={disabled === true || busy}
    className={`btn ${kind} ${children === undefined ? "square" : ""} ${className}`}
  >
    {busy ? <span className="spin" aria-hidden="true" /> : icon !== undefined && <Icon name={icon} />}
    {children !== undefined && <span>{children}</span>}
  </button>
)

export const LinkButton = (
  { kind = "soft", icon, label, children, ...link }: LinkProps & {
    readonly kind?: Kind
    readonly icon?: IconName
    readonly label?: string
    readonly children?: ReactNode
  }
) => (
  <Link {...link} aria-label={label} title={label} className={`btn ${kind} ${children === undefined ? "square" : ""}`}>
    {icon !== undefined && <Icon name={icon} />}
    {children !== undefined && <span>{children}</span>}
  </Link>
)

export const Avatar = ({ person, size = 30 }: { readonly person: Pick<Person, "name" | "color">; readonly size?: number }) => (
  <span
    className="avatar"
    title={person.name}
    style={{ width: size, height: size, background: person.color, fontSize: Math.max(12, Math.round(size * 0.4)) }}
  >
    {Array.from(person.name.trim())[0]?.toUpperCase() ?? "?"}
  </span>
)
export const Avatars = ({ people, size = 30, max = 4 }: { readonly people: ReadonlyArray<Person>; readonly size?: number; readonly max?: number }) => (
  <span className="avatars">
    {people.slice(0, max).map((p) => <Avatar key={p.id} person={p} size={size} />)}
    {people.length > max && <span className="avatar more" style={{ width: size, height: size }}>+{people.length - max}</span>}
  </span>
)

export const Field = (
  { label, hidden = false, icon, hint, ...input }: InputHTMLAttributes<HTMLInputElement> & {
    readonly label: string
    readonly hidden?: boolean
    readonly icon?: IconName
    readonly hint?: string
  }
) => {
  const id = useId()
  return (
    <div className={`field ${icon === undefined ? "" : "with-icon"}`}>
      <label htmlFor={id} className={hidden ? "sr" : ""}>{label}</label>
      <span className="field-box">
        {icon !== undefined && <Icon name={icon} />}
        <input id={id} {...input} />
      </span>
      {hint !== undefined && <small>{hint}</small>}
    </div>
  )
}

export const Select = (
  { label, options, onPick, ...rest }: Omit<SelectHTMLAttributes<HTMLSelectElement>, "onChange"> & {
    readonly label: string
    readonly options: ReadonlyArray<readonly [value: string, text: string]>
    readonly onPick: (value: string) => void
  }
) => (
  <select aria-label={label} className="select" {...rest} onChange={(e) => onPick(e.target.value)}>
    {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
  </select>
)

export const Tag = ({ tone = "soft", children }: { readonly tone?: "soft" | "neutral" | "warn"; readonly children: ReactNode }) => (
  <span className={`tag ${tone}`}>{children}</span>
)

export const Toggle = (
  { label, checked, onToggle, disabled }: {
    readonly label: string
    readonly checked: boolean
    readonly onToggle: (on: boolean) => void
    readonly disabled?: boolean
  }
) => (
  <label className="toggle">
    <span>{label}</span>
    <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onToggle(e.target.checked)} />
  </label>
)

export const Dialog = (
  { title, onClose, children, width = 460 }: {
    readonly title: string
    readonly onClose: () => void
    readonly children: ReactNode
    readonly width?: number
  }
) => {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return createPortal(
    <dialog
      ref={ref}
      aria-label={title}
      className="dialog"
      style={{ maxWidth: width }}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current) onClose()
      }}
      // Excalidraw listens to the keyboard on the whole page.
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="dialog-in">
        <header>
          <h2>{title}</h2>
          <Button kind="ghost" icon="close" aria-label="Fermer" onClick={onClose} />
        </header>
        {children}
      </div>
    </dialog>,
    document.body
  )
}

export interface MenuItem {
  readonly label: string
  readonly icon?: IconName
  readonly danger?: boolean
  readonly onPick: () => void
}
export const Menu = ({ label, items, icon = "more", kind = "ghost" }: {
  readonly label: string
  readonly items: ReadonlyArray<MenuItem>
  readonly icon?: IconName
  readonly kind?: Kind
}) => {
  const [at, setAt] = useState<{ top: number; right: number } | null>(null)
  const button = useRef<HTMLSpanElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (at === null) return
    list.current?.querySelector("button")?.focus()
    const close = (e: Event) => {
      if (!(e.target instanceof Node && list.current?.contains(e.target))) setAt(null)
    }
    window.addEventListener("pointerdown", close)
    window.addEventListener("scroll", close, true)
    return () => {
      window.removeEventListener("pointerdown", close)
      window.removeEventListener("scroll", close, true)
    }
  }, [at])
  return (
    <span ref={button} className="menu-anchor">
      <Button
        kind={kind}
        icon={icon}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          const box = button.current!.getBoundingClientRect()
          const height = items.length * 38 + 16
          setAt(at === null
            ? { top: box.bottom + height > innerHeight ? Math.max(8, box.top - height) : box.bottom + 4, right: innerWidth - box.right }
            : null)
        }}
      />
      {at !== null && createPortal(
        <div
          ref={list}
          role="menu"
          className="menu"
          style={at}
          onKeyDown={(e) => {
            e.stopPropagation()
            const all = Array.from(list.current?.querySelectorAll("button") ?? [])
            const i = all.indexOf(document.activeElement as HTMLButtonElement)
            if (e.key === "Escape") setAt(null)
            if (e.key === "ArrowDown") all[(i + 1) % all.length]?.focus()
            if (e.key === "ArrowUp") all[(i - 1 + all.length) % all.length]?.focus()
          }}
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              className={item.danger === true ? "danger" : ""}
              onClick={() => {
                setAt(null)
                item.onPick()
              }}
            >
              {item.icon !== undefined && <Icon name={item.icon} />}
              {item.label}
            </button>
          ))}
        </div>,
        document.body
      )}
    </span>
  )
}

export const Empty = ({ title, children }: { readonly title: string; readonly children?: ReactNode }) => (
  <div className="empty">
    <h2>{title}</h2>
    {children}
  </div>
)
export const Loading = () => <div className="loading" role="status"><span className="spin" /><span className="sr">Chargement</span></div>

interface Toast {
  readonly id: number
  readonly text: string
  readonly bad: boolean
  readonly action?: { readonly label: string; readonly run: () => void } | undefined
}
interface Say {
  (text: string, action?: Toast["action"]): void
  readonly error: (error: unknown) => void
}
const Toasts = createContext<Say | null>(null)

/** Short messages at the bottom of the screen: `say("Lien copié")`, `say.error(e)`. */
export const useSay = (): Say => useContext(Toasts)!

export const ToastProvider = ({ children }: { readonly children: ReactNode }) => {
  const [toasts, setToasts] = useState<ReadonlyArray<Toast>>([])
  const [say] = useState<Say>(() => {
    let next = 0
    const push = (text: string, bad: boolean, action?: Toast["action"]) => {
      const id = next++
      setToasts((all) => [...all.slice(-2), { id, text, bad, action }])
      setTimeout(() => setToasts((all) => all.filter((t) => t.id !== id)), bad || action !== undefined ? 8000 : 4000)
    }
    return Object.assign((text: string, action?: Toast["action"]) => push(text, false, action), {
      error: (error: unknown) => push(error instanceof Error ? error.message : "Quelque chose a échoué.", true)
    })
  })
  const shown = useRef<HTMLDivElement>(null)
  // A modal dialog covers the whole page: only a popover opened after it stays readable.
  useEffect(() => {
    shown.current?.hidePopover()
    if (toasts.length > 0) shown.current?.showPopover()
  }, [toasts])
  return (
    <Toasts.Provider value={say}>
      {children}
      <div ref={shown} popover="manual" className="toasts" role="status">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.bad ? "bad" : ""}`}>
            <span>{t.text}</span>
            {t.action !== undefined && (
              <button
                type="button"
                onClick={() => {
                  t.action?.run()
                  setToasts((all) => all.filter((x) => x.id !== t.id))
                }}
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </Toasts.Provider>
  )
}

/** Asks for one line of text, or for a yes when `field` is absent. */
export const Ask = ({ title, text, field, initial = "", action, danger = false, onDone, onClose }: {
  readonly title: string
  readonly text?: ReactNode
  readonly field?: string
  readonly initial?: string
  readonly action: string
  readonly danger?: boolean
  readonly onDone: (value: string) => Promise<unknown> | unknown
  readonly onClose: () => void
}) => {
  const [value, setValue] = useState(initial)
  const [busy, setBusy] = useState(false)
  const say = useSay()
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (field !== undefined && value.trim() === "") return
          setBusy(true)
          try {
            await onDone(value.trim())
            onClose()
          } catch (error) {
            say.error(error)
            setBusy(false)
          }
        }}
      >
        {text !== undefined && <p className="muted">{text}</p>}
        {field !== undefined && (
          <Field label={field} value={value} maxLength={200} autoFocus onFocus={(e) => e.target.select()} onChange={(e) => setValue(e.target.value)} />
        )}
        <div className="dialog-actions">
          <Button onClick={onClose}>Annuler</Button>
          <Button type="submit" kind={danger ? "danger" : "primary"} busy={busy}>{action}</Button>
        </div>
      </form>
    </Dialog>
  )
}

export const copyText = async (text: string) => {
  // Browsers only give this to HTTPS pages and to localhost. At home, many people type an address like http://192.168.1.10.
  if (navigator.clipboard !== undefined) return navigator.clipboard.writeText(text)
  const area = document.createElement("textarea")
  area.value = text
  area.style.position = "fixed"
  area.style.opacity = "0"
  // Behind an open dialog, nothing can be selected.
  const place = document.querySelector("dialog[open]") ?? document.body
  place.append(area)
  area.select()
  const copied = document.execCommand("copy")
  area.remove()
  if (!copied) throw new Error("The browser refused to copy")
}
