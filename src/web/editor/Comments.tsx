import { type UseQueryResult, useQuery } from "@tanstack/react-query"
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import type { Drawing, Element, Person, Thread, User } from "../../shared/Domain.ts"
import { boxOf, fold } from "../../shared/elements.ts"
import { api as server, run } from "../api.ts"
import { ago } from "../format.ts"
import { named, t } from "../i18n.ts"
import { audience, refresh } from "../queries.ts"
import { Avatar, Bones, Button, Empty, Notice, Select, tip, useSay } from "../ui.tsx"
import { centre, type ExcalidrawImperativeAPI, fromExcalidraw, place, useView } from "./excalidraw.ts"

/** Where a new thread goes. `placing`: the next tap on the drawing says where. */
export type Draft = { readonly placing: true } | { readonly placing: false; readonly x: number; readonly y: number; readonly elementId: string | null }

/** A thread hooked to an element counts from its corner, and stays in place when the element is gone. */
const spot = (at: { readonly x: number; readonly y: number; readonly elementId: string | null }, elements: ReadonlyMap<string, Element>) => {
  const e = at.elementId === null ? undefined : elements.get(at.elementId)
  return e === undefined ? { x: at.x, y: at.y } : { x: e.x + at.x, y: e.y + at.y }
}

export const Pins = ({ active, api, draft, onDraft, onPick, threads }: {
  readonly api: ExcalidrawImperativeAPI
  readonly threads: ReadonlyArray<Thread>
  readonly active: string | null
  readonly draft: Draft | null
  readonly onPick: (id: string) => void
  readonly onDraft: (draft: Draft) => void
}) => {
  const view = useView(api)
  const [, redraw] = useState(0)
  useEffect(() => api.onChange(() => redraw((n) => n + 1)), [api])
  // Deleted elements too: their threads keep pointing to where they were.
  const elements = new Map(fromExcalidraw(api.getSceneElementsIncludingDeleted()).map((e) => [e.id, e]))
  const shown = threads.filter((x) => x.resolvedAt === null || x.id === active)

  // A thread opened from the list may be off screen.
  useEffect(() => {
    const thread = threads.find((x) => x.id === active)
    if (thread === undefined) return
    const s = api.getAppState()
    const p = spot(thread, new Map(fromExcalidraw(api.getSceneElementsIncludingDeleted()).map((e) => [e.id, e])))
    const at = place({ scrollX: s.scrollX, scrollY: s.scrollY, zoom: s.zoom.value }, p.x, p.y)
    if (at.left < 40 || at.top < 60 || at.left > s.width - 40 || at.top > s.height - 60) {
      api.updateScene({ appState: { scrollX: s.width / 2 / s.zoom.value - p.x, scrollY: s.height / 2 / s.zoom.value - p.y } })
    }
  }, [active, threads, api])

  return (
    <div className="pins">
      {shown.map((thread) => {
        const p = spot(thread, elements)
        const author = thread.comments[0]?.author
        if (author === undefined) return null
        return (
          <button
            key={thread.id}
            type="button"
            className={`pin ${thread.id === active ? "on" : ""} ${thread.resolvedAt === null ? "" : "done"}`}
            style={{ ...place(view, p.x, p.y), background: author.color }}
            aria-label={t("Thread by {name}", { name: named(author.name) })}
            {...tip(named(author.name), thread.comments[0]?.body)}
            onClick={() => onPick(thread.id)}
          >
            {author.name.charAt(0).toUpperCase()}
          </button>
        )
      })}
      {draft?.placing === false && <span className="pin new" style={place(view, spot(draft, elements).x, spot(draft, elements).y)} aria-hidden="true">+</span>}
      {draft?.placing === true && (
        <button
          type="button"
          className="placing"
          aria-label={t("Choose where the comment goes")}
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect()
            // Activated from the keyboard, there is no position: the centre of the screen will do.
            const c = e.detail === 0 ? centre(api) : { x: (e.clientX - box.left) / view.zoom - view.scrollX, y: (e.clientY - box.top) / view.zoom - view.scrollY }
            const under = fromExcalidraw(api.getSceneElements()).findLast((el) => {
              if (el.type === "frame" || el["containerId"] != null) return false
              const b = boxOf(el)
              return c.x >= b.x && c.x <= b.x + b.width && c.y >= b.y && c.y <= b.y + b.height
            })
            onDraft(under === undefined
              ? { placing: false, ...c, elementId: null }
              : { placing: false, x: c.x - under.x, y: c.y - under.y, elementId: under.id })
          }}
        />
      )}
    </div>
  )
}

const usePeople = (drawing: string, enabled: boolean): ReadonlyArray<Person> => {
  const { data } = useQuery({ ...audience(drawing), enabled })
  return useMemo(() => (data ?? []).map((m) => m.user), [data])
}

const Body = ({ text, people }: { readonly text: string; readonly people: ReadonlyArray<Person> }) => {
  const parts = useMemo((): ReadonlyArray<ReactNode> => {
    if (people.length === 0) return [text]
    const names = people.map((p) => p.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).sort((a, b) => b.length - a.length)
    return text.split(new RegExp(`(@(?:${names.join("|")}))`, "g")).map((part, i) => (i % 2 === 1 ? <strong key={`${i}${part}`} className="mention">{part}</strong> : part))
  }, [text, people])
  return <p className="comment-body">{parts}</p>
}

const Composer = ({ action, autoFocus = false, guestName, label, onCancel, onSend, people }: {
  readonly label: string
  readonly action: string
  readonly people: ReadonlyArray<Person>
  readonly guestName: string | null
  readonly autoFocus?: boolean
  readonly onSend: (body: string, mentions: ReadonlyArray<string>) => Promise<unknown>
  readonly onCancel?: () => void
}) => {
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const [pick, setPick] = useState(0)
  const area = useRef<HTMLTextAreaElement>(null)
  const say = useSay()
  const caret = area.current?.selectionStart ?? text.length
  const typing = /(?:^|\s)@([^\s@]{0,30})$/.exec(text.slice(0, caret))?.[1]
  const found = typing === undefined || guestName !== null ? [] : people.filter((p) => fold(p.name).split(" ").some((w) => w.startsWith(fold(typing)))).slice(0, 5)
  const choose = (p: Person) => {
    const start = caret - (typing?.length ?? 0) - 1
    const next = `${text.slice(0, start)}@${p.name} ${text.slice(caret)}`
    setText(next)
    setPick(0)
    requestAnimationFrame(() => {
      area.current?.focus()
      area.current?.setSelectionRange(start + p.name.length + 2, start + p.name.length + 2)
    })
  }
  const send = async () => {
    const body = text.trim()
    if (body === "" || busy) return
    setBusy(true)
    try {
      await onSend(body, people.filter((p) => body.includes(`@${p.name}`)).map((p) => p.id))
      setText("")
    } catch (error) {
      say.error(error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault()
        void send()
      }}
    >
      <label>
        <span className="small"><strong>{label}</strong></span>
        <textarea
          ref={area}
          className="input"
          rows={3}
          maxLength={5000}
          value={text}
          // biome-ignore lint/a11y/noAutofocus: opened by an explicit action
          autoFocus={autoFocus}
          placeholder={guestName === null ? t("@ to tell someone") : ""}
          onChange={(e) => {
            setText(e.target.value)
            setPick(0)
          }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (found.length > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
              e.preventDefault()
              setPick((n) => (n + (e.key === "ArrowDown" ? 1 : found.length - 1)) % found.length)
            } else if (found.length > 0 && (e.key === "Enter" || e.key === "Tab")) {
              e.preventDefault()
              choose(found[pick] ?? found[0]!)
            } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send()
            else if (e.key === "Escape") onCancel?.()
          }}
        />
      </label>
      {found.length > 0 && (
        <ul className="mentions">
          {found.map((p, i) => (
            <li key={p.id}>
              <button type="button" className={i === pick ? "on" : ""} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(p)}>
                <Avatar person={p} size={24} named />{p.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="row">
        <Button type="submit" kind="primary" busy={busy} disabled={text.trim() === ""}>{action}</Button>
        {onCancel !== undefined && <Button onClick={onCancel}>{t("Cancel")}</Button>}
      </div>
    </form>
  )
}

export const CommentsPanel = ({ active, drawing, draft, guestName, mayComment, onActive, onDraft, online, threads, user }: {
  readonly drawing: Drawing
  readonly user: User | null
  readonly guestName: string | null
  readonly mayComment: boolean
  readonly threads: UseQueryResult<ReadonlyArray<Thread>, Error>
  readonly active: string | null
  readonly onActive: (id: string | null) => void
  readonly draft: Draft | null
  readonly onDraft: (draft: Draft | null) => void
  readonly online: boolean
}) => {
  const [filter, setFilter] = useState("open")
  const people = usePeople(drawing.id, user !== null)
  const say = useSay()
  if (threads.isPending) return online ? <Bones rows={3} faces /> : <p className="muted">{t("Comments need a connection.")}</p>
  if (threads.isError) return <p className="muted">{threads.error.message}</p>
  const all = threads.data
  const opened = all.filter((x) => x.resolvedAt === null)
  const lists: Record<string, ReadonlyArray<Thread>> = {
    open: opened,
    done: all.filter((x) => x.resolvedAt !== null),
    me: opened.filter((x) => x.mentionsMe)
  }
  // The thread on screen stays in the list whatever the filter: it may just have been resolved.
  const shown = (lists[filter] ?? opened).concat(all.filter((x) => x.id === active && !(lists[filter] ?? opened).includes(x))).toReversed()
  const name = guestName === null ? {} : { guestName }
  const attempt = (job: Promise<unknown>, done: string) => job.then(() => refresh("threads", "drawings")).then(() => say(done), say.error)

  return (
    <>
      <div className="row">
        <Select
          label={t("Filter the threads")}
          value={filter}
          className="select grow"
          options={[["open", t("Open ({n})", { n: opened.length })], ["done", t("Resolved ({n})", { n: lists["done"]!.length })], ...(user === null ? [] : [["me", t("Mentioning me ({n})", { n: lists["me"]!.length })] as const])]}
          onPick={setFilter}
        />
        {mayComment && <Button icon="plus" aria-label={t("New comment")} className={draft === null ? "" : "on"} onClick={() => onDraft(draft === null ? { placing: true } : null)} />}
      </div>
      {draft?.placing === true && <Notice>{t("Click the drawing where you want to comment.")}</Notice>}
      {draft?.placing === false && (
        <article className="thread on">
          <Composer
            label={t("New comment")}
            action={t("Send")}
            people={people}
            guestName={guestName}
            autoFocus
            onCancel={() => onDraft(null)}
            onSend={async (body, mentions) => {
              const made = await run(server.comments.open({
                params: { id: drawing.id },
                payload: { x: draft.x, y: draft.y, elementId: draft.elementId, body, mentions, ...name }
              }))
              await refresh("threads", "drawings")
              onActive(made.id)
            }}
          />
        </article>
      )}
      {shown.length === 0 && draft === null && (
        <Empty title={filter === "open" ? t("No open threads") : t("Nothing here")}>
          {mayComment && filter === "open" && (
            <Button icon="chat" onClick={() => onDraft({ placing: true })}>{t("Comment on a place")}</Button>
          )}
        </Empty>
      )}
      {shown.map((thread) => (
        <article key={thread.id} className={`thread ${thread.id === active ? "on" : ""}`}>
          {thread.comments.map((c) => (
            <div key={c.id} className="comment">
              <Avatar person={c.author} size={32} named />
              <div className="grow">
                <div className="small"><strong>{named(c.author.name)}</strong> <span className="muted">{c.guest ? t("without an account, {when}", { when: ago(c.createdAt) }) : ago(c.createdAt)}</span></div>
                <Body text={c.body} people={people} />
              </div>
            </div>
          ))}
          {thread.id === active
            ? (
              <>
                {mayComment && (
                  <Composer
                    label={t("Reply")}
                    action={t("Send")}
                    people={people}
                    guestName={guestName}
                    onSend={async (body, mentions) => {
                      await run(server.comments.reply({ params: { id: drawing.id, thread: thread.id }, payload: { body, mentions, ...name } }))
                      await refresh("threads", "drawings")
                    }}
                  />
                )}
                {user !== null && mayComment && (
                  <div className="row">
                    <Button
                      icon={thread.resolvedAt === null ? "check" : "undo"}
                      onClick={() => void attempt(run(server.comments.resolve({ params: { id: drawing.id, thread: thread.id }, payload: { resolved: thread.resolvedAt === null } })), thread.resolvedAt === null ? t("Thread resolved") : t("Thread open again"))}
                    >
                      {thread.resolvedAt === null ? t("Resolve") : t("Open again")}
                    </Button>
                    {(thread.comments[0]?.author.id === user.id || drawing.access === "manage") && (
                      <Button
                        kind="ghost"
                        icon="trash"
                        aria-label={t("Delete the thread")}
                        onClick={() => void attempt(run(server.comments.remove({ params: { id: drawing.id, thread: thread.id } })), t("Thread deleted")).then(() => onActive(null))}
                      />
                    )}
                  </div>
                )}
              </>
            )
            : <div><Button onClick={() => onActive(thread.id)}>{mayComment ? t("Reply") : t("See on the drawing")}</Button></div>}
        </article>
      ))}
      {!mayComment && <p className="muted small">{user === null ? t("This link does not allow comments.") : t("Your rights do not allow comments.")}</p>}
    </>
  )
}
