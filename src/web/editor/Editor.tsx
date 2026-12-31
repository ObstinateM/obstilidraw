import { CaptureUpdateAction, Excalidraw, MainMenu, reconcileElements, restoreElements } from "@excalidraw/excalidraw"
import "@excalidraw/excalidraw/index.css"
import type { AppState, BinaryFileData, BinaryFiles, Collaborator, SocketId } from "@excalidraw/excalidraw/types"
import { useQuery } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { allows, type Element, type User } from "../../shared/Domain.ts"
import { MAX_SELECTED } from "../../shared/Protocol.ts"
import { alive, bounds } from "../../shared/elements.ts"
import { api as server, currentLink, run } from "../api.ts"
import { EDITOR_LANG, named, plural, rich, t } from "../i18n.ts"
import { Icon, type IconName } from "../icons.tsx"
import { flush, holdDrawing } from "../offline.ts"
import { client, refresh, threads as threadsQuery } from "../queries.ts"
import { setTheme, useTheme } from "../theme.ts"
import { Button, Empty, LinkButton, Loading, Name, Tag, tip, useSay } from "../ui.tsx"
import { AssistantPanel } from "./AssistantPanel.tsx"
import { CommentsPanel, type Draft, Pins } from "./Comments.tsx"
import { crowdOf, Faces, FollowFrame, useArrivals, useFollow } from "./Crowd.tsx"
import type { Opened } from "./EditorPage.tsx"
import "./editor.css"
import { cursorId, type ExcalidrawImperativeAPI, filesOf, filesRecord, fromExcalidraw, loadFonts, toExcalidraw, whenLoaded } from "./excalidraw.ts"
import { HistoryPanel } from "./HistoryPanel.tsx"
import { Images } from "./images.ts"
import { createOnServer, keepLocally } from "./save.ts"
import { Session, type Status, useSession } from "./session.ts"
import { ShapesPanel, storeShapes } from "./ShapesPanel.tsx"
import { ShareDialog } from "./ShareDialog.tsx"

export type PanelName = "shapes" | "comments" | "history" | "assistant"
const PANELS: ReadonlyArray<readonly [PanelName, string, IconName]> = [
  ["shapes", t("Shapes"), "shapes"],
  ["comments", t("Comments"), "chat"],
  ["history", t("History"), "clock"],
  ["assistant", "Assistant", "spark"]
]
/** Width under which Excalidraw switches to its own phone layout. */
const NARROW = 730
const SHARED_STATE = ["viewBackgroundColor", "gridSize", "gridStep", "gridModeEnabled"] as const

interface Props {
  readonly opened: Opened
  readonly user: User | null
  /** full: in the application. link: through a share link. embed: inside another site, only looking. */
  readonly mode: "full" | "link" | "embed"
  readonly guestName?: string | null
  readonly startPanel?: string | undefined
  readonly thread?: string | undefined
  readonly element?: string | undefined
}

export const Editor = (props: Props) => {
  const [files, setFiles] = useState<ReadonlyArray<BinaryFileData> | null>(null)
  const { drawing } = props.opened
  useEffect(() => {
    let on = true
    void Promise.all([filesOf(drawing.id, drawing.elements), loadFonts()]).then(([f]) => on && setFiles(f))
    return () => {
      on = false
    }
  }, [drawing])
  return files === null ? <Loading wide /> : <Board {...props} files={files} />
}

const useWidth = () => {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    if (ref.current === null) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width))
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])
  return [ref, width] as const
}

/** Says "Saved" for a moment when the last edit is on disk, then only shows the tick. */
const State = ({ status, pending }: { readonly status: Status; readonly pending: number }) => {
  const [just, setJust] = useState(false)
  const before = useRef(status)
  useEffect(() => {
    const landed = status === "saved" && (before.current === "saving" || before.current === "offline")
    before.current = status
    setJust(landed)
    if (!landed) return
    const timer = setTimeout(() => setJust(false), 1600)
    return () => clearTimeout(timer)
  }, [status])
  if (status === "offline") {
    return <Tag tone="warn">{pending > 0 ? plural(pending, "Offline, {n} element to send", "Offline, {n} elements to send") : t("Offline")}</Tag>
  }
  if (status === "denied") return <Tag tone="warn">{t("Access removed")}</Tag>
  if (status === "saved") {
    return (
      <span className={`state ${just ? "drawn" : ""}`} {...tip(t("Saved"), t("Every change is kept on the server"))}>
        <Icon name="check" size={18} />
        <span className={just ? "state-text" : "sr"}>{t("Saved")}</span>
      </span>
    )
  }
  return (
    <span className="state" {...tip(status === "connecting" ? t("Connecting to the server") : t("Saving"))}>
      <span className="spin" />
      <span className="sr">{t("Saving changes")}</span>
    </span>
  )
}

const Board = ({ element, files, guestName = null, mode, opened, startPanel, thread, user }: Props & { readonly files: ReadonlyArray<BinaryFileData> }) => {
  const navigate = useNavigate()
  const say = useSay()
  const theme = useTheme()
  const { drawing } = opened
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null)
  const [onApi] = useState(() => whenLoaded(setApi))
  const [title, setTitle] = useState(drawing.title)
  const [panel, setPanel] = useState<PanelName | null>(() => PANELS.find(([name]) => name === startPanel)?.[0] ?? null)
  const [tool, setTool] = useState<"diagram" | "code">("diagram")
  const [sharing, setSharing] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [active, setActive] = useState<string | null>(thread ?? null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [over, setOver] = useState<ReactNode>(null)
  const [ref, width] = useWidth()
  const narrow = width < NARROW

  const meta = useRef({ ...drawing, title, isNew: opened.isNew })
  meta.current.title = title
  const [session] = useState(() =>
    new Session({ id: drawing.id, elements: drawing.elements, appState: drawing.appState, pending: opened.pending, guestName })
  )
  const state = useSession(session)
  // The server has the last word, but its answer must not make the toolbar blink on opening.
  const canEdit = state.you === null ? allows(drawing.access, "edit") : state.canEdit
  const editable = canEdit && mode !== "embed" && state.status !== "denied"
  const mayComment = mode !== "embed" && allows(drawing.access, "comment")

  // Life of the session

  useEffect(() => {
    const release = holdDrawing(drawing.id)
    const { elements: _, appState: __, ...summary } = drawing
    const stopKeeping = mode === "full"
      ? keepLocally(session, () => ({ ...summary, title: meta.current.title }), () => meta.current.isNew)
      : () => {}
    let timer: ReturnType<typeof setTimeout> | undefined
    const start = async () => {
      if (meta.current.isNew) {
        try {
          await createOnServer(session, { ...summary, title: meta.current.title })
          meta.current.isNew = false
        } catch {
          timer = setTimeout(start, 5000)
          return
        }
      }
      session.connect()
    }
    void start()
    return () => {
      clearTimeout(timer)
      stopKeeping()
      session.close()
      release()
      setTimeout(() => void flush().then(() => refresh("drawings", "recent")), 800)
    }
  }, [session, drawing, mode])

  // Between the session and the canvas

  const images = useRef<Images | null>(null)
  const applying = useRef(false)
  const shared = useRef<Readonly<Record<string, unknown>>>(drawing.appState)

  useEffect(() => {
    if (api === null) return
    const mover = new Images(drawing.id, api, (message) => say.error(new Error(message)))
    mover.seen(files.map((f) => f.id))
    images.current = mover
    void mover.flush()
    void mover.download(drawing.elements)

    const show = (elements: ReadonlyArray<Element>, replace: boolean) => {
      const incoming = restoreElements(toExcalidraw(elements), null)
      const next = replace && !busy(api.getAppState())
        ? incoming
        : reconcileElements(api.getSceneElementsIncludingDeleted() as never, incoming as never, api.getAppState())
      applying.current = true
      api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER })
      applying.current = false
      void mover.download(elements)
    }
    const crowd = () => {
      const people = new Map<SocketId, Collaborator>()
      for (const p of session.getState().peers) {
        if (p.id === session.getState().you?.id) continue
        const at = session.pointers.get(p.id)
        people.set(p.id as SocketId, {
          id: cursorId(p.userId ?? p.id, p.color),
          socketId: p.id as SocketId,
          username: p.name,
          color: { background: p.color, stroke: p.color },
          button: at?.button ?? "up",
          selectedElementIds: Object.fromEntries((at?.selected ?? []).map((id) => [id, true as const])),
          ...(at?.pointer == null ? {} : { pointer: at.pointer })
        })
      }
      api.updateScene({ collaborators: people })
    }
    let frame = 0
    const off = session.on({
      elements: show,
      appState: (next) => {
        shared.current = next
        api.updateScene({ appState: next as Partial<AppState> as never, captureUpdate: CaptureUpdateAction.NEVER })
      },
      pointers: () => {
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(crowd)
      },
      changed: (what) => {
        if (what === "comments") void client.invalidateQueries({ queryKey: ["threads", drawing.id] })
        if (what === "versions") void client.invalidateQueries({ queryKey: ["versions", drawing.id] })
        if (what === "title") {
          void run(server.drawings.get({ params: { id: drawing.id } })).then((d) => setTitle(d.title)).catch(() => {})
        }
      }
    })
    // The server may have answered before the editor was ready to listen.
    if (session.getState().you !== null) {
      show(session.sorted(), true)
      crowd()
    }
    return () => {
      off()
      cancelAnimationFrame(frame)
      mover.stop()
    }
  }, [api, session, drawing, files, say])

  // Opened from a search result: go to the element that matched.
  useEffect(() => {
    if (api === null) return
    const target = element === undefined ? undefined : api.getSceneElements().find((e) => e.id === element)
    const all = bounds(alive(fromExcalidraw(api.getSceneElements())))
    const { height, width } = api.getAppState()
    // A drawing that has to be shrunk needs some air around it.
    const large = target === undefined && all !== null && (all.width > width * 0.85 || all.height > height * 0.7)
    api.setViewport({
      target: target ?? api.getSceneElements(),
      animation: false,
      ...(large ? { fit: "contain" as const, offsets: { top: height * 0.075, bottom: height * 0.075, left: width * 0.075, right: width * 0.075 } } : { fit: "scale-down" as const })
    })
    if (target !== undefined) api.updateScene({ appState: { selectedElementIds: { [target.id]: true } } })
  }, [api, element])

  const onChange = useCallback((scene: Parameters<NonNullable<React.ComponentProps<typeof Excalidraw>["onChange"]>>[0], appState: AppState, all: BinaryFiles) => {
    if (applying.current || !session.getState().canEdit && session.getState().you !== null) return
    const elements = fromExcalidraw(scene)
    const behind = session.edit(elements)
    if (behind.length > 0 && !busy(appState)) {
      // A remote edit arrived while this element was being changed here, and it won: show it now.
      const incoming = restoreElements(toExcalidraw(behind), null)
      setTimeout(() => {
        const current = apiRef.current
        if (current === null || busy(current.getAppState())) return
        current.updateScene({
          elements: reconcileElements(current.getSceneElementsIncludingDeleted() as never, incoming as never, current.getAppState()),
          captureUpdate: CaptureUpdateAction.NEVER
        })
      }, 0)
    }
    const changed = Object.fromEntries(
      SHARED_STATE.filter((key) => appState[key] !== undefined && appState[key] !== (shared.current[key] ?? DEFAULTS[key])).map((key) => [key, appState[key]])
    )
    if (Object.keys(changed).length > 0) {
      shared.current = { ...shared.current, ...changed }
      session.editAppState(changed)
    }
    void images.current?.upload(elements, all)
  }, [session])
  const apiRef = useRef(api)
  apiRef.current = api

  const lastPointer = useRef(0)
  const onPointerUpdate = useCallback((p: { pointer: { x: number; y: number; tool: "pointer" | "laser" }; button: "down" | "up" }) => {
    const now = performance.now()
    if (now - lastPointer.current < 40 && p.button === "up") return
    lastPointer.current = now
    session.send({
      _tag: "Pointer",
      pointer: p.pointer,
      button: p.button,
      selected: Object.keys(apiRef.current?.getAppState().selectedElementIds ?? {}).slice(0, MAX_SELECTED)
    })
  }, [session])

  // Around the canvas

  const { peers, you } = state
  const crowd = useMemo(() => crowdOf(peers, you), [peers, you])
  const connected = state.status === "saved" || state.status === "saving"
  useArrivals(crowd, connected && mode !== "embed")
  const following = useFollow(api, session, crowd)
  const list = useQuery({ ...threadsQuery(drawing.id), enabled: mode !== "embed" && !opened.isNew })
  const open = (name: PanelName | null) => {
    setPanel(name)
    setOver(null)
    if (name !== "comments") {
      setDraft(null)
      setActive(null)
    }
  }
  const rename = async (name: string) => {
    setTitle(name)
    try {
      if (!meta.current.isNew) await run(server.drawings.update({ params: { id: drawing.id }, payload: { title: name } }))
      await refresh("drawings", "recent")
    } catch (error) {
      setTitle(title)
      say.error(error)
    }
  }
  const heading = (
    <h1>
      <Name
        label={t("Name of the drawing")}
        value={title}
        editing={renaming}
        onEdit={editable && mode === "full" ? setRenaming : undefined}
        onDone={(name) => void rename(name)}
      />
    </h1>
  )
  const leave = () => void navigate({ to: "/c/$id", params: { id: drawing.collectionId } })

  if (state.status === "denied") {
    return (
      <Empty title={t("This drawing is no longer open to you")}>
        <p>{t("It was deleted, or its sharing has changed.")}</p>
        {mode === "full" && <LinkButton to="/" kind="primary">{t("See my drawings")}</LinkButton>}
      </Empty>
    )
  }

  const available = PANELS.filter(([name]) =>
    name === "comments" ? mode !== "embed" : mode === "full" && (name === "history" || editable) && !opened.isNew
  )
  const watched = state.live !== null && state.live.presenter.id !== state.you?.id
  const entry = (
    <>
      {mode === "full" && editable && <Button kind="primary" onClick={() => setSharing(true)}>{t("Share")}</Button>}
      {mode === "link" && user === null && (
        <a className="btn primary" href={`/sign-in?to=${encodeURIComponent(`/d/${drawing.id}`)}`}>{t("Sign in")}</a>
      )}
      {mode === "link" && user !== null && <LinkButton to="/" kind="soft">{t("My drawings")}</LinkButton>}
    </>
  )
  // The panel comes over them, and has its own: they stay in place so that nothing moves.
  const actions = (
    <div className="editor-actions">
      <Faces crowd={crowd} following={following} />
      {mode === "full" && !narrow && (
        <LinkButton to="/d/$id/present" params={{ id: drawing.id }} icon="play">{t("Present")}</LinkButton>
      )}
      {entry}
      {available.length > 0 && (
        <Button
          icon={available.length === 1 ? "chat" : "side"}
          aria-label={available.length === 1 ? t("Comments") : t("Open the panel")}
          onClick={() => open(available.length === 1 ? "comments" : list.data?.some((x) => x.resolvedAt === null) === true || !editable ? "comments" : "shapes")}
        />
      )}
    </div>
  )

  return (
    <div className={`editor ${panel === null ? "" : "with-panel"} ${draft?.placing === true ? "choosing" : ""}`}>
      {narrow && mode !== "embed" && (
        <header className="editor-head">
          {mode === "full" ? <Button kind="ghost" icon="back" aria-label={t("Back to drawings")} onClick={leave} /> : null}
          {heading}
          <State status={state.status} pending={state.pending} />
          <span className="push" />
          <Faces crowd={crowd} following={following} max={width < 480 ? 1 : 3} />
          {available.some(([n]) => n === "comments") && <Button icon="chat" aria-label={t("Comments")} onClick={() => open("comments")} />}
          {mode === "full" && editable && <Button kind="primary" icon="share" aria-label={t("Share")} onClick={() => setSharing(true)} />}
          {mode === "full" && <Button icon="side" aria-label={t("Open the panel")} onClick={() => open(editable ? "shapes" : "history")} />}
        </header>
      )}
      <main ref={ref} className="canvas" aria-label={t("Drawing {title}", { title })}>
        <Excalidraw
          onExcalidrawAPI={onApi}
          langCode={EDITOR_LANG}
          name={title}
          theme={theme}
          onThemeChange={(next) => setTheme(next === "dark" ? "dark" : "light")}
          initialData={() => ({
            elements: toExcalidraw(alive(drawing.elements)),
            appState: { viewBackgroundColor: "#ffffff", ...(drawing.appState as Partial<AppState>), currentItemFontFamily: 5 },
            files: filesRecord(files)
          })}
          isCollaborating
          // Shortcuts work at once, without a first click on the drawing.
          handleKeyboardGlobally={mode !== "embed"}
          autoFocus={mode !== "embed"}
          viewModeEnabled={!editable}
          onChange={onChange}
          onPointerUpdate={onPointerUpdate}
          onLibraryChange={(items) => {
            if (items.length === 0 || mode !== "full") return
            void storeShapes(items).then(
              () => say(t("Shape kept in your libraries"), { label: t("See it"), run: () => open("shapes") }),
              say.error
            )
            void api?.updateLibrary({ libraryItems: [] })
          }}
          renderTopRightUI={(mobile) => (mobile || narrow ? null : actions)}
          UIOptions={{ canvasActions: { toggleTheme: true, clearCanvas: editable, loadScene: editable } }}
        >
          <MainMenu>
            {mode === "full" && <MainMenu.Item icon={<Icon name="back" />} onSelect={leave}>{t("Back to drawings")}</MainMenu.Item>}
            {mode === "full" && editable && <MainMenu.Item icon={<Icon name="text" />} onSelect={() => setTimeout(() => setRenaming(true))}>{t("Rename")}</MainMenu.Item>}
            {mode === "full" && !opened.isNew && (
              <MainMenu.Item icon={<Icon name="play" />} onSelect={() => void navigate({ to: "/d/$id/present", params: { id: drawing.id } })}>
                {t("Present")}
              </MainMenu.Item>
            )}
            <MainMenu.Separator />
            {editable && <MainMenu.DefaultItems.LoadScene />}
            <MainMenu.DefaultItems.Export />
            <MainMenu.DefaultItems.SaveAsImage />
            <MainMenu.DefaultItems.SearchMenu />
            <MainMenu.DefaultItems.Help />
            {editable && <MainMenu.DefaultItems.ClearCanvas />}
            <MainMenu.Separator />
            <MainMenu.DefaultItems.ToggleTheme allowSystemTheme={false} />
            {editable && <MainMenu.DefaultItems.ChangeCanvasBackground />}
          </MainMenu>
        </Excalidraw>
        {!narrow && mode !== "embed" && (
          <div className="editor-title">
            {mode === "full" && (
              <span className="where">
                <Link to="/c/$id" params={{ id: drawing.collectionId }}>{named(drawing.collectionName)}</Link>
                <span> /</span>
              </span>
            )}
            {heading}
            {editable || state.status === "offline" ? <State status={state.status} pending={state.pending} /> : null}
            {!editable && <Tag>{t("View only")}</Tag>}
          </div>
        )}
        {api !== null && mode !== "embed" && over === null && (
          <Pins
            api={api}
            threads={list.data ?? []}
            active={active}
            draft={draft}
            onPick={(id) => {
              setPanel("comments")
              setActive(id)
              setDraft(null)
            }}
            onDraft={(d) => {
              setPanel("comments")
              setDraft(d)
            }}
          />
        )}
        {over}
        {over === null && <FollowFrame following={following} />}
        {draft?.placing === true && over === null && (
          <div className="floating" role="status">
            <span>{t("Click the drawing where you want to comment.")}</span>
            <Button onClick={() => setDraft(null)}>{t("Cancel")}</Button>
          </div>
        )}
        {watched && draft?.placing !== true && over === null && following.person === null && (
          <div className="floating" role="status">
            <span>{rich("{name} is presenting this drawing", { name: <strong>{state.live?.presenter.name}</strong> })}</span>
            {currentLink() === null
              ? <LinkButton to="/d/$id/follow" params={{ id: drawing.id }} kind="primary">{t("Follow")}</LinkButton>
              : <LinkButton to="/l/$token/follow" params={{ token: currentLink()! }} kind="primary">{t("Follow")}</LinkButton>}
          </div>
        )}
      </main>
      {/* There from the start, so that the drawing does not make room for it later. */}
      {panel !== null && (
        <aside className="panel" aria-label={PANELS.find(([n]) => n === panel)?.[1]}>
          <div className="panel-tabs">
            {available.map(([name, label, icon]) => (
              <Button key={name} kind="ghost" icon={icon} aria-label={label} aria-pressed={name === panel} className={name === panel ? "on" : ""} onClick={() => open(name)} />
            ))}
            <span className="push" />
            {entry}
            <Button kind="ghost" icon="close" aria-label={t("Close the panel")} onClick={() => open(null)} />
          </div>
          <div className="panel-title">
            <h2>{PANELS.find(([n]) => n === panel)?.[1]}</h2>
            <Faces crowd={crowd} following={following} />
          </div>
          {panel === "shapes" && api !== null && <ShapesPanel api={api} />}
          {panel === "comments" && api !== null && (
            <CommentsPanel
              drawing={drawing}
              user={user}
              guestName={guestName}
              mayComment={mayComment}
              threads={list}
              active={active}
              onActive={(id) => {
                setActive(id)
                setDraft(null)
              }}
              draft={draft}
              onDraft={setDraft}
              online={connected}
            />
          )}
          {panel === "history" && api !== null && (
            <HistoryPanel drawing={drawing} editable={editable} session={session} onShow={setOver} onRestored={() => say(t("Version restored"))} />
          )}
          {panel === "assistant" && api !== null && <AssistantPanel api={api} onShow={setOver} tab={tool} onTab={setTool} />}
        </aside>
      )}
      {sharing && <ShareDialog drawing={{ ...drawing, title }} user={user} onClose={() => setSharing(false)} />}
    </div>
  )
}

const DEFAULTS: Readonly<Record<(typeof SHARED_STATE)[number], unknown>> = {
  viewBackgroundColor: "#ffffff",
  gridSize: 20,
  gridStep: 5,
  gridModeEnabled: false
}

/** True while an element is being drawn, moved, resized or typed in. */
const busy = (s: Partial<AppState>) =>
  s.newElement != null || s.editingTextElement != null || s.resizingElement != null || s.multiElement != null ||
  s.selectedElementsAreBeingDragged === true || s.isResizing === true || s.isRotating === true || s.selectedLinearElement?.isDragging === true
