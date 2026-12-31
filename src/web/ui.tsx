import { Link, type LinkProps } from "@tanstack/react-router"
import {
  type ButtonHTMLAttributes, createContext, type InputHTMLAttributes, type MouseEvent, type ReactNode, type SelectHTMLAttributes,
  useContext, useEffect, useId, useLayoutEffect, useRef, useState
} from "react"
import { createPortal } from "react-dom"
import type { Person } from "../shared/Domain.ts"
import { t } from "./i18n.ts"
import { Icon, type IconName } from "./icons.tsx"

type Kind = "primary" | "soft" | "ghost" | "danger"

/** What the bubble of `Tips` says about an element: a few words, and a second line when it helps. */
export const tip = (text: string | undefined, note?: string) => ({ "data-tip": text, "data-note": note })

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly kind?: Kind
  readonly icon?: IconName
  readonly busy?: boolean
}
/** Without children, give it an aria-label: it becomes a square icon button, and the label its bubble. */
export const Button = ({ kind = "soft", icon, busy = false, children, className = "", disabled, title, ...rest }: ButtonProps) => (
  <button
    type="button"
    {...tip(title ?? (children === undefined ? rest["aria-label"] : undefined))}
    {...rest}
    disabled={disabled === true || busy}
    aria-busy={busy || undefined}
    className={`btn ${kind} ${children === undefined ? "square" : ""} ${busy && icon === undefined ? "covered" : ""} ${className}`}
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
  <Link {...link} aria-label={label} {...tip(label)} className={`btn ${kind} ${children === undefined ? "square" : ""}`}>
    {icon !== undefined && <Icon name={icon} />}
    {children !== undefined && <span>{children}</span>}
  </Link>
)

/** `note`: what this person is doing. `live`: they are there right now. `named`: their name is written next to it. */
export const Avatar = ({ person, size = 30, live = false, note, named = false }: {
  readonly person: Pick<Person, "name" | "color">
  readonly size?: number
  readonly live?: boolean
  readonly note?: string | undefined
  readonly named?: boolean
}) => (
  <span
    {...(named ? { "aria-hidden": true } : { role: "img", "aria-label": person.name, ...tip(person.name, note) })}
    className={`avatar ${live ? "live" : ""}`}
    style={{ width: size, height: size, background: person.color, fontSize: Math.max(12, Math.round(size * 0.4)) }}
  >
    {Array.from(person.name.trim())[0]?.toUpperCase() ?? "?"}
  </span>
)
/** The people in `live` come first and wear a green dot. */
export const Avatars = ({ people, live = [], size = 30, max = 4, note }: {
  readonly people: ReadonlyArray<Person>
  readonly live?: ReadonlyArray<Person>
  readonly size?: number
  readonly max?: number
  /** Said of those who are there. */
  readonly note?: string
}) => {
  const there = new Set(live.map((p) => p.id))
  const all = [...live, ...people.filter((p) => !there.has(p.id))]
  const rest = all.slice(max)
  return (
    <span className="avatars">
      {all.slice(0, max).map((p) => <Avatar key={p.id} person={p} size={size} live={there.has(p.id)} note={there.has(p.id) ? note : undefined} />)}
      {rest.length > 0 && (
        <span className="avatar more" {...tip(rest.map((p) => p.name).join(", "))} style={{ width: size, height: size }}>+{rest.length}</span>
      )}
    </span>
  )
}
/** Somebody in a list: face, name, and one line about them. */
export const PersonLine = ({ person, under, size = 34, live = false }: {
  readonly person: Pick<Person, "name" | "color">
  readonly under?: ReactNode
  readonly size?: number
  readonly live?: boolean
}) => (
  <span className="person grow">
    <Avatar person={person} size={size} live={live} named />
    <span className="grow">
      <span className="clip">{person.name}</span>
      {under !== undefined && <span className="muted small clip">{under}</span>}
    </span>
  </span>
)

/** Puts `box` against `anchor`, below when there is room, and always inside the window. */
const place = (box: HTMLElement, anchor: Element, align: "start" | "centre" | "end", gap = 6) => {
  const a = anchor.getBoundingClientRect()
  const { offsetHeight: height, offsetWidth: width } = box
  const under = a.bottom + gap + height <= innerHeight - 8 || a.top < height + gap
  const left = align === "start" ? a.left : align === "end" ? a.right - width : a.left + a.width / 2 - width / 2
  box.style.left = `${Math.max(8, Math.min(left, innerWidth - width - 8))}px`
  box.style.top = `${under ? Math.min(a.bottom + gap, Math.max(8, innerHeight - height - 8)) : a.top - gap - height}px`
  box.style.setProperty("--from", under ? "-1" : "1")
}

const TIP_AFTER = 400
/** One bubble for the whole application: it shows the `tip` of whatever is under the pointer or has the focus. */
const Tips = () => {
  const box = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState<{ readonly at: Element; readonly text: string; readonly note: string | null } | null>(null)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let current: Element | null = null
    let closed = 0
    const hide = () => {
      clearTimeout(timer)
      current = null
      setShown((was) => {
        if (was !== null) closed = Date.now()
        return null
      })
    }
    const look = (e: Event) => {
      const at = e.target instanceof Element ? e.target.closest("[data-tip]") : null
      if (at === current && at !== null) return
      hide()
      const text = at?.getAttribute("data-tip") ?? null
      if (at === null || text === null) return
      current = at
      // From one icon to the next, the answer comes at once.
      timer = setTimeout(() => at.isConnected && setShown({ at, text, note: at.getAttribute("data-note") }), Date.now() - closed < 300 ? 0 : TIP_AFTER)
    }
    const over = (e: PointerEvent) => {
      if (e.pointerType !== "touch") look(e)
    }
    const focus = (e: FocusEvent) => {
      if (e.target instanceof Element && e.target.matches(":focus-visible")) look(e)
    }
    document.addEventListener("pointerover", over)
    document.addEventListener("focusin", focus)
    const gone = ["pointerdown", "keydown", "scroll", "focusout", "dragstart"] as const
    for (const name of gone) document.addEventListener(name, hide, true)
    document.documentElement.addEventListener("pointerleave", hide)
    return () => {
      clearTimeout(timer)
      document.removeEventListener("pointerover", over)
      document.removeEventListener("focusin", focus)
      for (const name of gone) document.removeEventListener(name, hide, true)
      document.documentElement.removeEventListener("pointerleave", hide)
    }
  }, [])
  useLayoutEffect(() => {
    if (box.current === null || shown === null) return
    box.current.showPopover()
    place(box.current, shown.at, "centre")
  }, [shown])
  if (shown === null) return null
  return (
    // Screen readers already hear the label of the element itself.
    <div ref={box} key={shown.text} popover="manual" className="tip" aria-hidden="true">
      {shown.text}
      {shown.note !== null && <small>{shown.note}</small>}
    </div>
  )
}

/** A button whose card opens as soon as the pointer rests on it, and with a click for fingers and keyboards. */
export const HoverCard = ({ label, className = "", children, card }: {
  readonly label: string
  readonly className?: string
  readonly children: ReactNode
  readonly card: ReactNode
}) => {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const soon = (next: boolean, wait: number) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setOpen(next), wait)
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  useLayoutEffect(() => {
    if (!open || box.current === null || root.current === null) return
    box.current.showPopover()
    place(box.current, root.current, "start")
    const outside = (e: Event) => {
      if (!(e.target instanceof Node && root.current?.contains(e.target))) setOpen(false)
    }
    document.addEventListener("pointerdown", outside)
    return () => document.removeEventListener("pointerdown", outside)
  }, [open])
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a shortcut for the pointer, the button inside does the same
    <span
      ref={root}
      onPointerEnter={(e) => {
        if (e.pointerType !== "touch") soon(true, 140)
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== "touch") soon(false, 220)
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") setOpen(false)
      }}
    >
      <button
        type="button"
        className={className}
        aria-label={label}
        aria-expanded={open}
        onClick={() => {
          clearTimeout(timer.current)
          // The pointer has usually opened it already: a click must not close it under the hand.
          setOpen(true)
        }}
      >
        {children}
      </button>
      {open && (
        <div
          ref={box}
          popover="manual"
          role="group"
          aria-label={label}
          className="card-pop"
          onClickCapture={(e) => {
            if (e.target instanceof Element && e.target.closest("a") !== null) setOpen(false)
          }}
        >
          {card}
        </div>
      )}
    </span>
  )
}

export const Field = (
  { label, hidden = false, icon, hint, shortcut, ...input }: InputHTMLAttributes<HTMLInputElement> & {
    readonly label: string
    readonly hidden?: boolean
    readonly icon?: IconName
    readonly hint?: string
    /** The key that brings the focus here, shown inside. Whoever renders the field listens to it. */
    readonly shortcut?: string
  }
) => {
  const id = useId()
  return (
    <div className={`field ${icon === undefined ? "" : "with-icon"}`}>
      <label htmlFor={id} className={hidden ? "sr" : ""}>{label}</label>
      <span className="field-box">
        {icon !== undefined && <Icon name={icon} />}
        <input id={id} {...input} />
        {shortcut !== undefined && <span className="kbd" aria-hidden="true">{shortcut}</span>}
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
  <select aria-label={label} className="select" {...rest} title={undefined} {...tip(rest.title)} onChange={(e) => onPick(e.target.value)}>
    {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
  </select>
)

export const Tag = ({ tone = "soft", children }: { readonly tone?: "soft" | "neutral" | "warn"; readonly children: ReactNode }) => (
  <span className={`tag ${tone}`}>{children}</span>
)

/** `aside` sits before the switch, on the same line: what it opens never pushes the lines below. `bare` gives it the place of the label. */
export const Toggle = (
  { label, aside, bare = false, checked, onToggle, disabled }: {
    readonly label: string
    readonly aside?: ReactNode
    readonly bare?: boolean
    readonly checked: boolean
    readonly onToggle: (on: boolean) => void
    readonly disabled?: boolean
  }
) => {
  const id = useId()
  return (
    <div className="toggle">
      <label htmlFor={id} className={bare ? "sr" : ""}>{label}</label>
      {aside}
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onToggle(e.target.checked)} />
    </div>
  )
}

/** A choice between two or three views, all of them in sight. */
export const Segments = <A extends string>({ label, value, options, onPick }: {
  readonly label: string
  readonly value: A
  readonly options: ReadonlyArray<readonly [value: A, text: string]>
  readonly onPick: (value: A) => void
}) => (
  <div className="segments" role="group" aria-label={label}>
    {options.map(([v, text]) => <button key={v} type="button" aria-pressed={v === value} onClick={() => onPick(v)}>{text}</button>)}
  </div>
)

/** A sentence that explains (`info`), warns or refuses, next to what it is about. */
export const Notice = ({ tone = "info", children }: { readonly tone?: "info" | "warn" | "bad"; readonly children: ReactNode }) => (
  <p className={`notice ${tone}`} role={tone === "info" ? undefined : "alert"}>{children}</p>
)

export const Dialog = (
  { title, actions, onClose, children, width = 460 }: {
    readonly title: string
    /** What is seldom done, beside the button that closes. */
    readonly actions?: ReactNode
    readonly onClose: () => void
    readonly children: ReactNode
    readonly width?: number
  }
) => {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    // One opens it to type. On a phone the keyboard would cover half of it, so it waits for a touch.
    if (matchMedia("(pointer: fine)").matches) dialog?.querySelector<HTMLInputElement>("input:is([type='text'], [type='email'], :not([type]))")?.focus()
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
          {actions}
          <Button kind="ghost" icon="close" aria-label={t("Close")} onClick={onClose} />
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
interface Point {
  readonly x: number
  readonly y: number
}
/** The list itself, against an element or under the pointer. */
const MenuList = ({ at, items, label, onClose }: {
  readonly at: Element | Point
  readonly label: string
  readonly items: ReadonlyArray<MenuItem>
  readonly onClose: () => void
}) => {
  const list = useRef<HTMLDivElement>(null)
  const [opener] = useState(() => (at instanceof Element ? at.querySelector("button") : document.activeElement as HTMLElement | null))
  const closed = useRef(onClose)
  closed.current = onClose
  useLayoutEffect(() => {
    const box = list.current
    if (box === null) return
    if (at instanceof Element) place(box, at, "end", 4)
    else {
      box.style.left = `${Math.max(8, Math.min(at.x, innerWidth - box.offsetWidth - 8))}px`
      box.style.top = `${at.y + box.offsetHeight > innerHeight - 8 ? Math.max(8, at.y - box.offsetHeight) : at.y}px`
      box.style.transformOrigin = "top left"
    }
    box.querySelector("button")?.focus({ preventScroll: true })
    const close = (e: Event) => {
      if (!(e.target instanceof Node && box.contains(e.target))) closed.current()
    }
    const gone = ["pointerdown", "scroll", "resize", "blur"] as const
    for (const name of gone) window.addEventListener(name, close, name === "scroll")
    return () => {
      for (const name of gone) window.removeEventListener(name, close, name === "scroll")
      // The focus goes back where it came from, unless it has already gone elsewhere.
      if (document.activeElement === document.body) opener?.focus({ preventScroll: true })
    }
  }, [at, opener])
  return (
    <div
      ref={list}
      role="menu"
      aria-label={label}
      className="menu"
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        const all = Array.from(list.current?.querySelectorAll("button") ?? [])
        const i = all.indexOf(document.activeElement as HTMLButtonElement)
        // Escape closes the menu, not the dialog under it.
        if (e.key === "Escape") e.preventDefault()
        if (e.key === "Escape" || e.key === "Tab") onClose()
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
            onClose()
            item.onPick()
          }}
        >
          {item.icon !== undefined && <Icon name={item.icon} />}
          {item.label}
        </button>
      ))}
    </div>
  )
}

export const Menu = ({ label, items, icon = "more", kind = "ghost" }: {
  readonly label: string
  readonly items: ReadonlyArray<MenuItem>
  readonly icon?: IconName
  readonly kind?: Kind
}) => {
  const [at, setAt] = useState<Element | null>(null)
  const anchor = useRef<HTMLSpanElement>(null)
  return (
    <span ref={anchor} className="menu-anchor">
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
          setAt(at === null ? anchor.current : null)
        }}
      />
      {/* An open dialog covers the whole page, its menus have to be in it. */}
      {at !== null && createPortal(<MenuList at={at} label={label} items={items} onClose={() => setAt(null)} />, at.closest("dialog") ?? document.body)}
    </span>
  )
}

/**
 * The same actions with the right button of the mouse, a long press, or the menu key.
 * Spread `on` on the element and render `menu` in it. A field keeps the menu of the browser, for its spelling and its clipboard.
 */
export const useContextMenu = (label: string, items: ReadonlyArray<MenuItem>) => {
  const [open, setOpen] = useState<{ readonly at: Point; readonly root: Element } | null>(null)
  return {
    on: {
      onContextMenu: (e: MouseEvent<HTMLElement>) => {
        // What is opened from an element is inside it for React, not on the page.
        if (items.length === 0 || !(e.target instanceof Element) || !e.currentTarget.contains(e.target)) return
        if (e.target.closest("input, textarea, select") !== null) return
        e.preventDefault()
        e.stopPropagation()
        setOpen({ at: { x: e.clientX, y: e.clientY }, root: e.currentTarget.closest("dialog") ?? document.body })
      }
    },
    menu: open !== null && createPortal(
      <MenuList key={`${open.at.x} ${open.at.y}`} at={open.at} label={label} items={items} onClose={() => setOpen(null)} />,
      open.root
    )
  }
}

/**
 * A name changed where it is read: a click, and it becomes a field of the same size. Enter or leaving
 * the field keeps it, Escape forgets it. Without `onEdit`, it is only read.
 */
export const Name = ({ editing, label, onDone, onEdit, shown, value }: {
  readonly value: string
  readonly label: string
  /** When it is not read as it is written. */
  readonly shown?: string
  readonly editing: boolean
  readonly onEdit?: ((editing: boolean) => void) | undefined
  readonly onDone: (value: string) => void
}) => {
  const field = useRef<HTMLInputElement>(null)
  const over = useRef(false)
  useLayoutEffect(() => {
    if (!editing) return
    over.current = false
    // A menu that closes gives the focus back first.
    field.current?.focus({ preventScroll: true })
    field.current?.select()
  }, [editing])
  if (onEdit === undefined) return <span className="name clip">{shown ?? value}</span>
  if (!editing) return <button type="button" className="name clip" {...tip(t("Rename"))} onClick={() => onEdit(true)}>{shown ?? value}</button>
  const end = (keep: boolean) => {
    if (over.current) return
    over.current = true
    const next = field.current?.value.trim() ?? ""
    onEdit(false)
    if (keep && next !== "" && next !== value) onDone(next)
  }
  return (
    <input
      ref={field}
      className="name"
      aria-label={label}
      defaultValue={value}
      maxLength={200}
      autoComplete="off"
      onBlur={() => end(true)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === "Enter" && !e.nativeEvent.isComposing) end(true)
        if (e.key === "Escape") {
          e.preventDefault()
          end(false)
        }
      }}
    />
  )
}

export const Empty = ({ title, children }: { readonly title: string; readonly children?: ReactNode }) => (
  <div className="empty">
    <h2>{title}</h2>
    {children}
  </div>
)
/** `wide`: alone on the page. When the shape of what comes is known, use `Bones` instead: nothing moves on arrival. */
export const Loading = ({ wide = false, children }: { readonly wide?: boolean; readonly children?: ReactNode }) => (
  <div className={`loading ${wide ? "page-wide" : ""}`} role="status">
    <span className="spin" />
    {children ?? <span className="sr">{t("Loading")}</span>}
  </div>
)
/** Grey shapes in the place of a list that is on its way, one row high each like the real ones. */
export const Bones = ({ rows = 4, faces = false }: { readonly rows?: number; readonly faces?: boolean }) => (
  <div className="bones" role="status">
    <span className="sr">{t("Loading")}</span>
    <ul className="list" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i}>
          {faces && <span className="bone disc" />}
          <span className="grow stack tight"><span className="bone line-1" /><span className="bone line-2" /></span>
        </li>
      ))}
    </ul>
  </div>
)

type Tone = "done" | "bad" | "busy"
interface Action {
  readonly label: string
  readonly run: () => void
}
interface Toast {
  readonly id: number
  readonly text: string
  readonly tone: Tone
  readonly action?: Action | undefined
}
/** A task on its way. It ends with `done` or `fail`, in the same place on the screen. */
interface Task {
  readonly update: (text: string) => void
  readonly done: (text?: string, action?: Action) => void
  readonly fail: (error: unknown) => void
}
interface Say {
  (text: string, action?: Action): void
  readonly error: (error: unknown) => void
  readonly busy: (text: string) => Task
}
const Toasts = createContext<Say | null>(null)

/** Short messages at the bottom of the screen: `say(t("Link copied"))`, `say.error(e)`, `say.busy(t("Saving"))`. */
export const useSay = (): Say => useContext(Toasts)!

const reason = (error: unknown) => (error instanceof Error ? error.message : t("Something went wrong."))
/** A task shorter than this is over before anybody could read about it. */
const BUSY_AFTER = 350

const ToastLine = ({ toast, onGone }: { readonly toast: Toast; readonly onGone: () => void }) => {
  const [held, setHeld] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const { action, text, tone } = toast
  const gone = useRef(onGone)
  gone.current = onGone
  useEffect(() => {
    if (toast.tone === "busy" || held) return
    const timer = setTimeout(() => setLeaving(true), toast.tone === "bad" || toast.action !== undefined ? 8000 : 4000)
    return () => clearTimeout(timer)
  }, [toast, held])
  useEffect(() => {
    if (!leaving) return
    const timer = setTimeout(() => gone.current(), 180)
    return () => clearTimeout(timer)
  }, [leaving])
  return (
    <div
      className={`toast ${tone} ${leaving ? "leaving" : ""}`}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
    >
      {tone === "busy" ? <span className="spin" /> : <Icon name={tone === "bad" ? "warn" : "check"} />}
      <span>{text}</span>
      {action !== undefined && (
        <button
          type="button"
          onClick={() => {
            action.run()
            setLeaving(true)
          }}
        >
          {action.label}
        </button>
      )}
    </div>
  )
}

export const ToastProvider = ({ children }: { readonly children: ReactNode }) => {
  const [toasts, setToasts] = useState<ReadonlyArray<Toast>>([])
  const [say] = useState<Say>(() => {
    let next = 0
    const put = (toast: Toast) =>
      setToasts((all) => all.some((t) => t.id === toast.id) ? all.map((t) => (t.id === toast.id ? toast : t)) : [...all.slice(-2), toast])
    const drop = (id: number) => setToasts((all) => all.filter((t) => t.id !== id))
    return Object.assign((text: string, action?: Action) => put({ id: next++, text, tone: "done", action }), {
      error: (error: unknown) => put({ id: next++, text: reason(error), tone: "bad" }),
      busy: (first: string): Task => {
        const id = next++
        let text = first
        let shown = false
        const timer = setTimeout(() => {
          shown = true
          put({ id, text, tone: "busy" })
        }, BUSY_AFTER)
        const end = (toast: Omit<Toast, "id"> | null) => {
          clearTimeout(timer)
          if (toast === null) drop(id)
          else put({ id, ...toast })
        }
        return {
          update: (now) => {
            text = now
            if (shown) put({ id, text, tone: "busy" })
          },
          done: (over, action) => end(over === undefined ? null : { text: over, tone: "done", action }),
          fail: (error) => end({ text: reason(error), tone: "bad" })
        }
      }
    })
  })
  const box = useRef<HTMLDivElement>(null)
  const under = useRef<Element | null>(null)
  // A modal dialog covers the whole page: only a popover opened after it stays readable.
  useEffect(() => {
    const dialog = Array.from(document.querySelectorAll("dialog[open]")).at(-1) ?? null
    const open = box.current?.matches(":popover-open") === true
    if (open && (toasts.length === 0 || dialog !== under.current)) box.current?.hidePopover()
    if (toasts.length > 0 && (!open || dialog !== under.current)) box.current?.showPopover()
    under.current = dialog
  }, [toasts])
  return (
    <Toasts.Provider value={say}>
      {children}
      <div ref={box} popover="manual" className="toasts" role="status">
        {toasts.map((t) => <ToastLine key={t.id} toast={t} onGone={() => setToasts((all) => all.filter((x) => x.id !== t.id))} />)}
      </div>
      <Tips />
    </Toasts.Provider>
  )
}

/** Changes a list on the page and lets the browser slide each card to its new place. */
export const glide = (change: () => void) => {
  if (document.startViewTransition === undefined || matchMedia("(prefers-reduced-motion: reduce)").matches) return change()
  document.startViewTransition(async () => {
    change()
    // React and the query cache both wait for the end of the current task before drawing.
    await new Promise((resolve) => setTimeout(resolve, 20))
  }).finished.catch(() => {})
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
          <Button onClick={onClose}>{t("Cancel")}</Button>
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
