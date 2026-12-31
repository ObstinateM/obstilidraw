import { useQuery } from "@tanstack/react-query"
import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { allows, type Collection, type Workspace } from "../shared/Domain.ts"
import { api, raw, run } from "./api.ts"
import { LANGUAGES, named, otherLang, plural, setLang, t } from "./i18n.ts"
import { Icon, type IconName, Mark } from "./icons.tsx"
import { flush, localDrawings, wipe } from "./offline.ts"
import { useChange, useMoveDrawing } from "./pages/actions.tsx"
import { useCollectionActions } from "./pages/collectionActions.tsx"
import { DragChip, dropOn, takes, useDragged } from "./pages/drag.tsx"
import { isWaiting, ROLES, useLocalDrawings } from "./pages/parts.tsx"
import { SearchBox } from "./pages/SearchBox.tsx"
import { NewCollection, NewWorkspace, WorkspaceDialog } from "./pages/Workspace.tsx"
import { collections, drawings, presence, useMe, useOnline, workspaces } from "./queries.ts"
import { setTheme, useTheme } from "./theme.ts"
import { Ask, Avatar, Avatars, Button, HoverCard, Menu, Name, PersonLine, tip, useContextMenu, useSay } from "./ui.tsx"
import "./pages/pages.css"

const TITLES: ReadonlyArray<readonly [path: string, title: string]> = [
  ["/shapes", t("Shapes")], ["/accounts", t("Accounts")], ["/trash", t("Trash")], ["/settings", t("Settings")], ["/search", t("Search")]
]

const CollectionLink = ({ collection }: { readonly collection: Collection }) => {
  const move = useMoveDrawing()
  const [over, setOver] = useState(false)
  const held = useDragged()
  const actions = useCollectionActions(collection)
  const context = useContextMenu(t("Actions on the collection {name}", { name: named(collection.name) }), actions.all)
  const ready = held !== null && takes(collection, held)
  const icon = <Icon name={collection.personal ? "pen" : "frame"} />
  return (
    <>
      {actions.name.editing
        ? <span className="nav-link">{icon}<span className="grow"><Name {...actions.name} /></span></span>
        : (
          <Link
            to="/c/$id"
            params={{ id: collection.id }}
            draggable={false}
            className={`nav-link ${ready ? "drop-ready" : ""} ${ready && over ? "drop-target" : ""}`}
            {...dropOn(ready, setOver, (drawing) => move.mutate({ id: drawing.id, to: collection }))}
            {...context.on}
          >
            {icon}
            <span className="grow clip">{named(collection.name)}</span>
            <span key={collection.drawings} className="count" {...tip(plural(collection.drawings, "{n} drawing", "{n} drawings"))}>{ready && over ? t("Move here") : collection.drawings || ""}</span>
          </Link>
        )}
      {context.menu}
      {actions.ui}
    </>
  )
}

/** The collections of one workspace, with who else can open them. */
const Group = ({ children, title, workspace }: {
  readonly workspace: Pick<Workspace, "id" | "name" | "personal" | "access"> & { readonly members?: number }
  readonly title: string
  readonly children: ReactNode
}) => {
  const navigate = useNavigate()
  const { user } = useMe()
  const [dialog, setDialog] = useState<"people" | "new" | "leave" | "remove" | null>(null)
  const [renaming, setRenaming] = useState(false)
  const rename = useChange((name: string) => run(api.workspaces.rename({ params: { id: workspace.id }, payload: { name } })),
    ["workspaces", "collections", "drawings", "recent", "libraries"])
  const close = () => setDialog(null)
  const manages = allows(workspace.access, "manage")
  const context = useContextMenu(t("Actions on the workspace {name}", { name: title }), [
    { label: manages ? t("Invite") : t("People"), icon: "people", onPick: () => setDialog("people") },
    ...(allows(workspace.access, "edit") ? [{ label: t("New collection"), icon: "plus", onPick: () => setDialog("new") } as const] : []),
    ...(manages && !workspace.personal ? [{ label: t("Rename"), icon: "pen", onPick: () => setRenaming(true) } as const] : []),
    // Alone in it, there is nobody to leave it to.
    ...(workspace.id === user.id || workspace.members === 1 ? [] : [{ label: t("Leave the workspace"), icon: "out", danger: true, onPick: () => setDialog("leave") } as const]),
    ...(manages && !workspace.personal ? [{ label: t("Delete"), icon: "trash", danger: true, onPick: () => setDialog("remove") } as const] : [])
  ])
  return (
    <nav aria-label={title}>
      <div className="nav-title" {...context.on}>
        <span className="grow">
          <Name
            label={t("Name of the workspace")}
            value={title}
            editing={renaming}
            onEdit={renaming ? setRenaming : undefined}
            onDone={(name) => rename.mutate(name)}
          />
        </span>
        <Button kind="ghost" icon="people" aria-label={t("People: {name}", { name: title })} onClick={() => setDialog("people")} />
        {allows(workspace.access, "edit") && (
          <Button kind="ghost" icon="plus" aria-label={t("New collection: {name}", { name: title })} onClick={() => setDialog("new")} />
        )}
      </div>
      {children}
      {context.menu}
      {dialog !== null && dialog !== "new" && <WorkspaceDialog key={dialog} start={dialog} workspace={workspace} onClose={close} />}
      {dialog === "new" && <NewCollection workspace={workspace} onClose={close} onMade={(made) => navigate({ to: "/c/$id", params: { id: made.id } })} />}
    </nav>
  )
}

const Workspaces = () => {
  const { user } = useMe()
  const mine = useQuery(collections)
  const others = (useQuery(workspaces).data ?? []).filter((w) => w.id !== user.id)
  const shared = (useQuery(drawings).data ?? []).filter((d) => d.workspaceAccess === null).length
  const [creating, setCreating] = useState(false)
  // Right after making one, the next thing to do is to invite people.
  const [made, setMade] = useState<string | null>(null)
  const fresh = others.find((w) => w.id === made)
  const links = (id: string) => (mine.data ?? []).filter((c) => c.workspace.id === id).map((c) => <CollectionLink key={c.id} collection={c} />)
  return (
    <>
    <Group workspace={{ id: user.id, name: user.name, personal: true, access: "manage" }} title={t("My workspace")}>
      {links(user.id)}
      {mine.isPending && ["w1", "w2", "w3"].map((k) => <span key={k} className="nav-link bones" aria-hidden="true"><span className="bone line-1" /></span>)}
      {mine.data === undefined && mine.isError && (
        <Button icon="redo" onClick={() => void mine.refetch()}>{t("Try again")}</Button>
      )}
    </Group>
    {others.map((w) => <Group key={w.id} workspace={w} title={w.name}>{links(w.id)}</Group>)}
    <Button kind="ghost" icon="plus" className="nav-new" onClick={() => setCreating(true)}>{t("New workspace")}</Button>
    {shared > 0 && (
      <nav aria-label={t("Shared with me")}>
        <Link to="/shared" className="nav-link">
          <Icon name="share" />
          <span className="grow">{t("Shared with me")}</span>
          <span className="count">{shared}</span>
        </Link>
      </nav>
    )}
    {creating && <NewWorkspace onClose={() => setCreating(false)} onMade={setMade} />}
    {fresh !== undefined && <WorkspaceDialog workspace={fresh} onClose={() => setMade(null)} />}
    </>
  )
}

const PageLink = ({ to, icon, children }: {
  readonly to: "/shapes" | "/accounts" | "/trash" | "/settings" | "/settings/api"
  readonly icon: IconName
  readonly children: string
}) => {
  const { pathname } = useLocation()
  const section = to.startsWith("/settings") ? "/settings" : to
  return (
    <Link to={to} className={`nav-link ${pathname.startsWith(section) ? "on" : ""}`}>
      <Icon name={icon} />
      {children}
    </Link>
  )
}

/** Always there, with at least the person who looks, so that nothing moves when the answer comes. */
const Online = () => {
  const { user } = useMe()
  const there = useQuery(presence).data ?? []
  const others = there.filter((p) => p.id !== user.id)
  const all = [...others, there.find((p) => p.id === user.id) ?? { ...user, drawings: [] }]
  const text = others.length === 0 ? t("Nobody else here") : t("{n} online", { n: all.length })
  return (
    <HoverCard
      label={others.length === 0 ? t("Online: you") : t("Online: you, {names}", { names: others.map((p) => p.name).join(", ") })}
      className="nav-online"
      card={
        <>
          <h3>{t("Online now")}</h3>
          {all.map((p) => (
            <PersonLine
              key={p.id}
              live
              person={p.id === user.id ? { ...p, name: t("{name} (you)", { name: p.name }) } : p}
              under={p.drawings.length === 0
                ? t("Looking around")
                : p.drawings.map((d, i) => (
                  <span key={d.id}>
                    {i === 0 ? `${t("On")} ` : ", "}
                    <Link to="/d/$id" params={{ id: d.id }} search={{}}>{d.title}</Link>
                  </span>
                ))}
            />
          ))}
        </>
      }
    >
      <span className="pulse" />
      {text}
      <Avatars people={others} size={24} max={3} />
    </HoverCard>
  )
}

const signOut = async () => {
  await raw("/auth/logout", { method: "POST" })
  await wipe()
  // A full load also empties what is in memory: nothing of this person stays in the tab.
  window.location.assign("/sign-in")
}

const Person = () => {
  const { user } = useMe()
  const theme = useTheme()
  const say = useSay()
  const [unsent, setUnsent] = useState(0)
  const leave = async () => {
    await flush()
    const waiting = (await localDrawings()).filter(isWaiting).length
    if (waiting > 0) setUnsent(waiting)
    else await signOut().catch(say.error)
  }
  return (
    <div className="nav-me row">
      <PersonLine person={user} under={user.role === "admin" ? ROLES.admin : user.email} />
      <Menu
        label={t("Your account")}
        items={[
          theme === "dark"
            ? { label: t("Light theme"), icon: "sun", onPick: () => setTheme("light") }
            : { label: t("Dark theme"), icon: "sun", onPick: () => setTheme("dark") },
          { label: LANGUAGES[otherLang], icon: "text", onPick: () => setLang(otherLang) },
          { label: t("Sign out"), icon: "out", onPick: () => void leave() }
        ]}
      />
      {unsent > 0 && (
        <Ask
          title={t("Sign out and lose drawings?")}
          text={plural(
            unsent,
            "{n} drawing has not been sent to the server yet. Signing out erases these changes from this device.",
            "{n} drawings have not been sent to the server yet. Signing out erases these changes from this device."
          )}
          action={t("Sign out anyway")}
          danger
          onDone={signOut}
          onClose={() => setUnsent(0)}
        />
      )}
    </div>
  )
}

const OfflineBanner = () => {
  const online = useOnline()
  const waiting = useLocalDrawings().filter(isWaiting).length
  if (online) return null
  return (
    <div className="offline" role="status">
      <Icon name="offline" />
      <span>
        <strong>{t("You are offline.")}</strong>{" "}
        {waiting === 0 ? t("Your changes will be sent when the network is back.") : plural(waiting, "{n} drawing waiting to be sent.", "{n} drawings waiting to be sent.")}
      </span>
    </div>
  )
}

/** Frame of every page outside the editor. Under 800 pixels the navigation becomes a drawer. */
export const Shell = () => {
  const { user } = useMe()
  const { pathname } = useLocation()
  const [open, setOpen] = useState(false)
  const drawer = useRef<HTMLElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const title = TITLES.find(([path]) => pathname.startsWith(path))?.[1] ?? t("Drawings")
  const admin = user.role === "admin"

  useEffect(() => {
    if (!open) return
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    drawer.current?.querySelector<HTMLElement>("a")?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    window.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("keydown", onKey)
      opener.current?.focus()
    }
  }, [open])

  // The slash goes to the search from anywhere, unless something is being typed.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || document.querySelector("dialog[open]") !== null) return
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select, [contenteditable]") !== null) return
      e.preventDefault()
      drawer.current?.querySelector<HTMLElement>("input[type=search]")?.focus()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  return (
    <div className="app">
      <header className="mobile-bar" inert={open}>
        <button type="button" className="bar-menu" aria-label={t("{title}, open the menu", { title })} aria-expanded={open} onClick={() => setOpen(true)}>
          <Mark size={28} />
          <span>{title}</span>
        </button>
        <button type="button" className="bar-me" aria-label={t("Open the menu")} onClick={() => setOpen(true)}><Avatar person={user} size={36} /></button>
      </header>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: only listens to the links inside, which the keyboard also clicks */}
      <aside
        ref={drawer}
        className={`nav ${open ? "open" : ""}`}
        onClick={(e) => {
          if (e.target instanceof Element && e.target.closest("a") !== null) setOpen(false)
        }}
      >
        <Link to="/" className="brand"><Mark /><span>Obstilidraw</span></Link>
        <SearchBox onEnter={() => setOpen(false)} />
        <Workspaces />
        <nav aria-label={t("Main")} className="nav-bottom">
          <PageLink to="/shapes" icon="shapes">{t("Shapes")}</PageLink>
          {admin && <PageLink to="/accounts" icon="people">{t("Accounts")}</PageLink>}
          <PageLink to="/trash" icon="trash">{t("Trash")}</PageLink>
          <PageLink to={admin ? "/settings" : "/settings/api"} icon="gear">{t("Settings")}</PageLink>
        </nav>
        <div className="nav-foot">
          <Online />
          <Person />
        </div>
      </aside>
      {open && <button type="button" className="nav-shade" aria-label={t("Close the menu")} tabIndex={-1} onClick={() => setOpen(false)} />}
      <div className="page" inert={open}>
        <OfflineBanner />
        <Outlet />
      </div>
      <DragChip />
    </div>
  )
}
