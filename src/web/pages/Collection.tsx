import { useQuery } from "@tanstack/react-query"
import { getRouteApi, Link, Navigate, useNavigate } from "@tanstack/react-router"
import { type DragEvent, type ReactNode, useEffect, useMemo, useState } from "react"
import { allows, type Collection, type DrawingSummary } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { capital } from "../format.ts"
import { LOCALE, named, plural, quoted, t } from "../i18n.ts"
import { Icon } from "../icons.tsx"
import type { LocalDrawing } from "../offline.ts"
import { collections, drawings, recent, refresh, useMe } from "../queries.ts"
import { Ask, Button, Empty, glide, Menu, type MenuItem, Select, useSay } from "../ui.tsx"
import { homeCollection, rememberCollection, useImport, useNewDrawing } from "./actions.tsx"
import { CardBones, DrawingCard } from "./DrawingCard.tsx"
import { placeOf, Problem, useLocalDrawings, useSmall, useTitle } from "./parts.tsx"
import { WorkspaceDialog } from "./Workspace.tsx"

const route = getRouteApi("/signed-in/shell/c/$id")

const SORTS = [["recent", t("Recently edited")], ["name", t("Name")], ["created", t("Recently created")]] as const
type Sort = (typeof SORTS)[number][0]
const ORDER: Record<Sort, (a: DrawingSummary, b: DrawingSummary) => number> = {
  recent: (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime(),
  name: (a, b) => a.title.localeCompare(b.title, LOCALE, { numeric: true, sensitivity: "base" }),
  created: (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
}
const SORT_KEY = "obstilidraw-sort"
const asSort = (value: string | null): Sort => SORTS.find(([key]) => key === value)?.[0] ?? "recent"
const useSort = () => {
  const [sort, setSort] = useState(() => asSort(localStorage.getItem(SORT_KEY)))
  return [sort, (value: string) => {
    localStorage.setItem(SORT_KEY, value)
    glide(() => setSort(asSort(value)))
  }] as const
}

/** Every drawing the person can open, with those the server has not received yet. */
const useDrawings = () => {
  const query = useQuery(drawings)
  const locals = useLocalDrawings()
  return useMemo(() => {
    const local = new Map(locals.map((l) => [l.id, l]))
    const known = new Set((query.data ?? []).map((d) => d.id))
    const only = locals.filter((l) => l.isNew && !known.has(l.id)).map((l): DrawingSummary => l.drawing)
    const all = query.data === undefined && only.length === 0 ? undefined : [...only, ...(query.data ?? [])]
    return { all, local, error: query.error, refetch: query.refetch }
  }, [query.data, query.error, query.refetch, locals])
}

const Grid = ({ all, local, under }: {
  readonly all: ReadonlyArray<DrawingSummary>
  readonly local: ReadonlyMap<string, LocalDrawing>
  readonly under?: (drawing: DrawingSummary) => string | undefined
}) => (
  <div className="grid">
    {all.map((d) => <DrawingCard key={d.id} drawing={d} local={local.get(d.id)} under={under?.(d)} />)}
  </div>
)

export const Home = () => {
  const all = useQuery(collections)
  if (all.data === undefined) return all.isError ? <Problem error={all.error} retry={all.refetch} /> : <main className="main"><CardBones /></main>
  const home = homeCollection(all.data)
  return home === undefined
    ? <Empty title={t("No drawings here yet")} />
    : <Navigate to="/c/$id" params={{ id: home.id }} replace />
}

export const SharedPage = () => {
  useTitle(t("Shared with me"))
  const { all, error, local, refetch } = useDrawings()
  const [sort, setSort] = useSort()
  if (all === undefined) return error === null ? <main className="main"><CardBones /></main> : <Problem error={error} retry={refetch} />
  const shown = all.filter((d) => d.workspaceAccess === null).sort(ORDER[sort])
  return (
    <main className="main">
      <header className="page-head">
        <div>
          <h1>{t("Shared with me")}</h1>
          <p>{t("Single drawings, from the workspaces of other people")}</p>
        </div>
        <Select label={t("Sort")} value={sort} options={SORTS} onPick={setSort} />
      </header>
      {shown.length === 0
        ? <Empty title={t("No single drawing is shared with you")} />
        : <Grid all={shown} local={local} under={(d) => (d.live.length > 0 ? undefined : d.workspace.name)} />}
    </main>
  )
}

const audience = (c: Collection, me: string): string =>
  c.workspace.id === me
    ? c.members === 1 ? t("only you") : plural(c.members - 1, "shared with {n} person", "shared with {n} people")
    : c.workspace.personal
    ? t("workspace of {name}", { name: c.workspace.name })
    : `${c.workspace.name}, ${c.members === 1 ? t("only you") : plural(c.members, "{n} person", "{n} people")}`

/** Files dropped anywhere on the page. Cards being moved are not files and are left alone. */
const useFileDrop = (send: ((files: ReadonlyArray<File>) => void) | null) => {
  const [over, setOver] = useState(false)
  const carries = (e: DragEvent) => send !== null && e.dataTransfer.types.includes("Files")
  return {
    over,
    handlers: {
      onDragOver: (e: DragEvent) => {
        if (!carries(e)) return
        e.preventDefault()
        setOver(true)
      },
      onDragLeave: (e: DragEvent) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setOver(false)
      },
      onDrop: (e: DragEvent) => {
        if (!carries(e)) return
        e.preventDefault()
        setOver(false)
        send?.(Array.from(e.dataTransfer.files))
      }
    }
  }
}

const OtherCollections = ({ all, me }: { readonly all: ReadonlyArray<Collection>; readonly me: string }) => (
  <nav aria-label={t("Other collections")} className="other-collections">
    {all.map((c) => (
      <Link key={c.id} to="/c/$id" params={{ id: c.id }}>
        <Icon name="next" />
        <span className="grow clip">{placeOf(c, me)}</span>
        {c.drawings > 0 && <span className="muted">{c.drawings}</span>}
      </Link>
    ))}
  </nav>
)

const CollectionView = ({ collection, others }: { readonly collection: Collection; readonly others: ReadonlyArray<Collection> }) => {
  const { user } = useMe()
  const small = useSmall()
  const say = useSay()
  const navigate = useNavigate()
  const { all, error, local, refetch } = useDrawings()
  const lately = useQuery(recent)
  const [sort, setSort] = useSort()
  const [dialog, setDialog] = useState<"people" | "rename" | "remove" | null>(null)
  const edits = allows(collection.access, "edit")
  const create = useNewDrawing()
  const importing = useImport(collection.id)
  const drop = useFileDrop(edits ? importing.send : null)
  useTitle(named(collection.name))
  useEffect(() => rememberCollection(collection.id), [collection.id])

  const shown = all?.filter((d) => d.collectionId === collection.id).sort(ORDER[sort])
  const elsewhere = small ? [] : (lately.data ?? []).filter((d) => d.collectionId !== collection.id).slice(0, 4)
  const close = () => setDialog(null)
  const count = shown?.length ?? collection.drawings

  const people = { label: allows(collection.access, "manage") ? t("Invite") : t("People"), icon: "people", onPick: () => setDialog("people") } as const
  const items: ReadonlyArray<MenuItem> = [
    ...(small
      ? [
        people,
        ...(edits ? [{ label: t("Import"), icon: "dl", onPick: importing.pick } as const] : []),
        ...SORTS.map(([key, label]): MenuItem => ({ label, icon: key === sort ? "check" : undefined, onPick: () => setSort(key) }))
      ]
      : []),
    ...(edits && !collection.personal
      ? [
        { label: t("Rename"), icon: "pen", onPick: () => setDialog("rename") },
        { label: t("Delete"), icon: "trash", danger: true, onPick: () => setDialog("remove") }
      ] as const
      : [])
  ]

  const newDrawing = (
    <Button
      kind="primary"
      icon="pen"
      className={small ? "big" : ""}
      busy={create.isPending}
      onClick={() => create.mutate({ in: collection })}
    >
      {t("New drawing")}
    </Button>
  )

  const body = (): ReactNode => {
    if (shown === undefined) return error === null ? <CardBones /> : <Problem error={error} retry={refetch} />
    if (shown.length > 0) return <Grid all={shown} local={local} />
    return (
      <Empty title={t("No drawings here yet")}>
        <p>
          {edits
            ? t("Start a drawing, or drop your .excalidraw files on this page.")
            : t("Drawings added to this collection will show up here.")}
        </p>
      </Empty>
    )
  }

  return (
    <main className={`main ${drop.over ? "dropping" : ""}`} {...drop.handlers}>
      <header className="page-head collection-head">
        <div className="grow">
          <div className="collection-title">
            {small && <Icon name="down" />}
            <h1 className="clip">{named(collection.name)}</h1>
            {items.length > 0 && <Menu label={t("Actions on the collection {name}", { name: named(collection.name) })} items={items} />}
          </div>
          {!small && <p>{count > 0 ? `${plural(count, "{n} drawing", "{n} drawings")}, ${audience(collection, user.id)}` : capital(audience(collection, user.id))}</p>}
        </div>
        {!small && (
          <>
            {count > 1 && <Select label={t("Sort")} value={sort} options={SORTS} onPick={setSort} />}
            <Button icon={people.icon} onClick={people.onPick}>{people.label}</Button>
            {edits && <Button icon="dl" busy={importing.busy} onClick={importing.pick}>{t("Import")}</Button>}
            {edits && newDrawing}
          </>
        )}
      </header>
      {body()}
      {small && <OtherCollections all={others} me={user.id} />}
      {small && edits && <div className="bottom-action">{newDrawing}</div>}
      {shown !== undefined && elsewhere.length > 0 && (
        <section aria-labelledby="elsewhere">
          <h2 id="elsewhere" className="section-title">{t("Recently opened elsewhere")}</h2>
          <Grid all={elsewhere} local={local} under={(d) => placeOf({ name: d.collectionName, workspace: d.workspace }, user.id)} />
        </section>
      )}
      {importing.ui}
      {dialog === "people" && <WorkspaceDialog workspace={{ ...collection.workspace, access: collection.access }} onClose={close} />}
      {dialog === "rename" && (
        <Ask
          title={t("Rename the collection")}
          field={t("Name")}
          initial={collection.name}
          action={t("Rename")}
          onDone={async (name) => {
            await run(api.collections.update({ params: { id: collection.id }, payload: { name } }))
            await refresh("collections", "drawings", "recent")
          }}
          onClose={close}
        />
      )}
      {dialog === "remove" && (
        <Ask
          title={t("Delete {title}?", { title: quoted(collection.name) })}
          text={t("Only an empty collection can be deleted.")}
          action={t("Delete")}
          danger
          onDone={async () => {
            await run(api.collections.remove({ params: { id: collection.id } }))
            await navigate({ to: "/", replace: true })
            await refresh("collections")
            say(t("The collection {title} is deleted", { title: quoted(collection.name) }))
          }}
          onClose={close}
        />
      )}
    </main>
  )
}

export const CollectionPage = () => {
  const { id } = route.useParams()
  const all = useQuery(collections)
  const collection = all.data?.find((c) => c.id === id)
  if (collection !== undefined) {
    return <CollectionView key={id} collection={collection} others={(all.data ?? []).filter((c) => c.id !== id)} />
  }
  if (all.isFetching) return <main className="main"><CardBones /></main>
  if (all.isError) return <Problem error={all.error} retry={all.refetch} />
  return (
    <Empty title={t("This collection does not exist or is not open to you")}>
      <Link to="/" className="btn primary" onClick={() => localStorage.removeItem("obstilidraw-collection")}><span>{t("See my drawings")}</span></Link>
    </Empty>
  )
}
