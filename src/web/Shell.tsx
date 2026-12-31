import { useQuery } from "@tanstack/react-query"
import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router"
import { type DragEvent, useEffect, useRef, useState } from "react"
import { allows, type Collection } from "../shared/Domain.ts"
import { raw } from "./api.ts"
import { plural } from "./format.ts"
import { Icon, type IconName, Mark } from "./icons.tsx"
import { flush, localDrawings, wipe } from "./offline.ts"
import { useMoveDrawing } from "./pages/actions.tsx"
import { DRAWING_TYPE } from "./pages/DrawingCard.tsx"
import { isWaiting, ROLES, useLocalDrawings } from "./pages/parts.tsx"
import { SearchBox } from "./pages/SearchBox.tsx"
import { NewCollection } from "./pages/ShareCollection.tsx"
import { collections, drawings, presence, useMe, useOnline } from "./queries.ts"
import { setTheme, useTheme } from "./theme.ts"
import { Ask, Avatar, Avatars, Button, HoverCard, Menu, PersonLine, tip, useSay } from "./ui.tsx"
import "./pages/pages.css"

const TITLES: ReadonlyArray<readonly [path: string, title: string]> = [
  ["/formes", "Formes"], ["/equipe", "Équipe"], ["/corbeille", "Corbeille"], ["/reglages", "Réglages"], ["/recherche", "Recherche"]
]

const CollectionLink = ({ collection }: { readonly collection: Collection }) => {
  const move = useMoveDrawing()
  const [over, setOver] = useState(false)
  const accepts = (e: DragEvent) => allows(collection.access, "edit") && e.dataTransfer.types.includes(DRAWING_TYPE)
  return (
    <Link
      to="/c/$id"
      params={{ id: collection.id }}
      className={`nav-link ${over ? "drop-target" : ""}`}
      onDragOver={(e) => {
        if (!accepts(e)) return
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (!accepts(e)) return
        e.preventDefault()
        setOver(false)
        move.mutate({ id: e.dataTransfer.getData(DRAWING_TYPE), to: collection })
      }}
    >
      <Icon name={collection.personal ? "lock" : "frame"} />
      <span className="grow clip">{collection.name}</span>
      <span key={collection.drawings} className="count" {...tip(plural(collection.drawings, "dessin"))}>{over ? "Déplacer ici" : collection.drawings}</span>
    </Link>
  )
}

const Collections = () => {
  const { user } = useMe()
  const navigate = useNavigate()
  const mine = useQuery(collections)
  const all = useQuery(drawings)
  const [creating, setCreating] = useState(false)
  const open = new Set((mine.data ?? []).map((c) => c.id))
  const shared = mine.data === undefined ? 0 : (all.data ?? []).filter((d) => !open.has(d.collectionId)).length
  return (
    <nav aria-label="Collections">
      <div className="nav-title">
        Collections
        {user.role !== "read" && <Button kind="ghost" icon="plus" aria-label="Nouvelle collection" onClick={() => setCreating(true)} />}
      </div>
      {mine.data?.map((c) => <CollectionLink key={c.id} collection={c} />)}
      {mine.isPending && ["w1", "w2", "w3"].map((k) => <span key={k} className="nav-link bones" aria-hidden="true"><span className="bone line-1" /></span>)}
      {mine.data === undefined && mine.isError && (
        <Button icon="redo" onClick={() => void mine.refetch()}>Réessayer</Button>
      )}
      {shared > 0 && (
        <Link to="/partages" className="nav-link">
          <Icon name="people" />
          <span className="grow">Partagés avec moi</span>
          <span className="count">{shared}</span>
        </Link>
      )}
      {creating && (
        <NewCollection
          onClose={() => setCreating(false)}
          onMade={(made) => navigate({ to: "/c/$id", params: { id: made.id } })}
        />
      )}
    </nav>
  )
}

const PageLink = ({ to, icon, children }: {
  readonly to: "/formes" | "/equipe" | "/corbeille" | "/reglages" | "/reglages/api"
  readonly icon: IconName
  readonly children: string
}) => {
  const { pathname } = useLocation()
  const section = to.startsWith("/reglages") ? "/reglages" : to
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
  const text = others.length === 0 ? "Personne d'autre ici" : `${all.length} en ligne`
  return (
    <HoverCard
      label={others.length === 0 ? "En ligne : vous" : `En ligne : vous, ${others.map((p) => p.name).join(", ")}`}
      className="nav-online"
      card={
        <>
          <h3>En ligne maintenant</h3>
          {all.map((p) => (
            <PersonLine
              key={p.id}
              live
              person={p.id === user.id ? { ...p, name: `${p.name} (vous)` } : p}
              under={p.drawings.length === 0
                ? "Parcourt l'application"
                : p.drawings.map((d, i) => (
                  <span key={d.id}>
                    {i === 0 ? "Sur " : ", "}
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
  window.location.assign("/connexion")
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
      <PersonLine person={user} under={ROLES[user.role]} />
      <Menu
        label="Votre compte"
        items={[
          theme === "dark"
            ? { label: "Thème clair", icon: "sun", onPick: () => setTheme("light") }
            : { label: "Thème sombre", icon: "sun", onPick: () => setTheme("dark") },
          { label: "Se déconnecter", icon: "out", onPick: () => void leave() }
        ]}
      />
      {unsent > 0 && (
        <Ask
          title="Se déconnecter et perdre des dessins ?"
          text={`${plural(unsent, "dessin n'a pas encore été envoyé", "dessins n'ont pas encore été envoyés")} au serveur. En vous déconnectant, vous effacez ces modifications de cet appareil.`}
          action="Se déconnecter quand même"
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
        <strong>Hors ligne.</strong>{" "}
        {waiting === 0 ? "Vos modifications partiront au retour du réseau." : `${plural(waiting, "dessin")} en attente d'envoi.`}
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
  const title = TITLES.find(([path]) => pathname.startsWith(path))?.[1] ?? "Dessins"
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
        <button type="button" className="bar-menu" aria-label={`${title}, ouvrir le menu`} aria-expanded={open} onClick={() => setOpen(true)}>
          <Mark size={28} />
          <span>{title}</span>
        </button>
        <button type="button" className="bar-me" aria-label="Ouvrir le menu" onClick={() => setOpen(true)}><Avatar person={user} size={36} /></button>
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
        <Collections />
        <nav aria-label="Principal" className="nav-bottom">
          <PageLink to="/formes" icon="shapes">Formes</PageLink>
          {admin && <PageLink to="/equipe" icon="share">Équipe</PageLink>}
          <PageLink to="/corbeille" icon="trash">Corbeille</PageLink>
          <PageLink to={admin ? "/reglages" : "/reglages/api"} icon="gear">Réglages</PageLink>
        </nav>
        <div className="nav-foot">
          <Online />
          <Person />
        </div>
      </aside>
      {open && <button type="button" className="nav-shade" aria-label="Fermer le menu" tabIndex={-1} onClick={() => setOpen(false)} />}
      <div className="page" inert={open}>
        <OfflineBanner />
        <Outlet />
      </div>
    </div>
  )
}
