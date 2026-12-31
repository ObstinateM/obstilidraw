import { useQuery } from "@tanstack/react-query"
import { getRouteApi, Link, Navigate, useNavigate } from "@tanstack/react-router"
import { type DragEvent, type ReactNode, useEffect, useMemo, useState } from "react"
import { allows, type Collection, type DrawingSummary } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { plural } from "../format.ts"
import { Icon } from "../icons.tsx"
import type { LocalDrawing } from "../offline.ts"
import { collections, drawings, recent, refresh } from "../queries.ts"
import { Ask, Button, Empty, glide, Menu, type MenuItem, Select, useSay } from "../ui.tsx"
import { homeCollection, rememberCollection, useImport, useNewDrawing } from "./actions.tsx"
import { CardBones, DrawingCard } from "./DrawingCard.tsx"
import { Problem, useLocalDrawings, useSmall, useTitle } from "./parts.tsx"
import { ShareCollection } from "./ShareCollection.tsx"

const route = getRouteApi("/signed-in/shell/c/$id")

const SORTS = [["recent", "Modifiés récemment"], ["nom", "Nom"], ["cree", "Créés récemment"]] as const
type Sort = (typeof SORTS)[number][0]
const ORDER: Record<Sort, (a: DrawingSummary, b: DrawingSummary) => number> = {
  recent: (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime(),
  nom: (a, b) => a.title.localeCompare(b.title, "fr", { numeric: true, sensitivity: "base" }),
  cree: (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
}
const SORT_KEY = "obstilidraw-tri"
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
  readonly under?: (drawing: DrawingSummary) => string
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
    ? <Empty title="Aucune collection ne vous est ouverte"><p>Demandez à un admin de vous ajouter à l'une d'elles.</p></Empty>
    : <Navigate to="/c/$id" params={{ id: home.id }} replace />
}

export const SharedPage = () => {
  useTitle("Partagés avec moi")
  const mine = useQuery(collections)
  const { all, error, local, refetch } = useDrawings()
  const [sort, setSort] = useSort()
  if (all === undefined || mine.data === undefined) {
    const failed = error ?? mine.error
    return failed === null ? <main className="main"><CardBones /></main> : <Problem error={failed} retry={() => Promise.all([refetch(), mine.refetch()])} />
  }
  const open = new Set(mine.data.map((c) => c.id))
  const shown = all.filter((d) => !open.has(d.collectionId)).sort(ORDER[sort])
  return (
    <main className="main">
      <header className="page-head">
        <div>
          <h1>Partagés avec moi</h1>
          <p>Des dessins isolés, dont la collection ne vous est pas ouverte</p>
        </div>
        <Select label="Trier" value={sort} options={SORTS} onPick={setSort} />
      </header>
      {shown.length === 0
        ? <Empty title="Aucun dessin isolé n'est partagé avec vous" />
        : <Grid all={shown} local={local} />}
    </main>
  )
}

const audience = (c: Collection): string =>
  c.personal ? "collection privée" : c.members > 1 ? `partagée avec ${plural(c.members - 1, "personne")}` : "pas encore partagée"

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

const OtherCollections = ({ all }: { readonly all: ReadonlyArray<Collection> }) => (
  <nav aria-label="Autres collections" className="other-collections">
    {all.map((c) => (
      <Link key={c.id} to="/c/$id" params={{ id: c.id }}>
        <Icon name="next" />
        <span className="grow clip">{c.name}</span>
        <span className="muted">{c.drawings}</span>
      </Link>
    ))}
  </nav>
)

const CollectionView = ({ collection, others }: { readonly collection: Collection; readonly others: ReadonlyArray<Collection> }) => {
  const small = useSmall()
  const say = useSay()
  const navigate = useNavigate()
  const { all, error, local, refetch } = useDrawings()
  const lately = useQuery(recent)
  const [sort, setSort] = useSort()
  const [dialog, setDialog] = useState<"share" | "rename" | "remove" | null>(null)
  const edits = allows(collection.access, "edit")
  const manages = allows(collection.access, "manage") && !collection.personal
  const create = useNewDrawing()
  const importing = useImport(collection.id)
  const drop = useFileDrop(edits ? importing.send : null)
  useTitle(collection.name)
  useEffect(() => rememberCollection(collection.id), [collection.id])

  const shown = all?.filter((d) => d.collectionId === collection.id).sort(ORDER[sort])
  const elsewhere = small ? [] : (lately.data ?? []).filter((d) => d.collectionId !== collection.id).slice(0, 4)
  const close = () => setDialog(null)

  const share: MenuItem = { label: "Partager", icon: "share", onPick: () => setDialog("share") }
  const items: ReadonlyArray<MenuItem> = [
    ...(small
      ? [
        ...(collection.personal ? [] : [share]),
        ...(edits ? [{ label: "Importer", icon: "dl", onPick: importing.pick } as const] : []),
        ...SORTS.map(([key, label]): MenuItem => ({ label, icon: key === sort ? "check" : undefined, onPick: () => setSort(key) }))
      ]
      : []),
    ...(manages
      ? [
        { label: "Renommer", icon: "pen", onPick: () => setDialog("rename") },
        { label: "Supprimer", icon: "trash", danger: true, onPick: () => setDialog("remove") }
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
      Nouveau dessin
    </Button>
  )

  const body = (): ReactNode => {
    if (shown === undefined) return error === null ? <CardBones /> : <Problem error={error} retry={refetch} />
    if (shown.length > 0) return <Grid all={shown} local={local} />
    return (
      <Empty title="Aucun dessin ici pour l'instant">
        <p>
          {edits
            ? "Commencez un dessin, ou déposez vos fichiers .excalidraw sur cette page."
            : "Les dessins ajoutés à cette collection apparaîtront ici."}
        </p>
        {edits && !small && newDrawing}
      </Empty>
    )
  }

  return (
    <main className={`main ${drop.over ? "dropping" : ""}`} {...drop.handlers}>
      <header className="page-head collection-head">
        <div className="grow">
          <div className="collection-title">
            {small && <Icon name="down" />}
            <h1 className="clip">{collection.name}</h1>
            {items.length > 0 && <Menu label={`Actions sur la collection ${collection.name}`} items={items} />}
          </div>
          {!small && <p>{plural(shown?.length ?? collection.drawings, "dessin")}, {audience(collection)}</p>}
        </div>
        {!small && (
          <>
            <Select label="Trier" value={sort} options={SORTS} onPick={setSort} />
            {!collection.personal && <Button icon="share" onClick={share.onPick}>Partager</Button>}
            {edits && <Button icon="dl" busy={importing.busy} onClick={importing.pick}>Importer</Button>}
            {edits && newDrawing}
          </>
        )}
      </header>
      {body()}
      {small && <OtherCollections all={others} />}
      {small && edits && <div className="bottom-action">{newDrawing}</div>}
      {shown !== undefined && elsewhere.length > 0 && (
        <section aria-labelledby="elsewhere">
          <h2 id="elsewhere" className="section-title">Ouverts récemment ailleurs</h2>
          <Grid all={elsewhere} local={local} under={(d) => d.collectionName} />
        </section>
      )}
      {importing.ui}
      {dialog === "share" && <ShareCollection collection={collection} onClose={close} />}
      {dialog === "rename" && (
        <Ask
          title="Renommer la collection"
          field="Nom"
          initial={collection.name}
          action="Renommer"
          onDone={async (name) => {
            await run(api.collections.update({ params: { id: collection.id }, payload: { name } }))
            await refresh("collections", "drawings", "recent")
          }}
          onClose={close}
        />
      )}
      {dialog === "remove" && (
        <Ask
          title={`Supprimer « ${collection.name} » ?`}
          text="Seule une collection vide peut être supprimée. Ses droits d'accès disparaissent avec elle."
          action="Supprimer"
          danger
          onDone={async () => {
            await run(api.collections.remove({ params: { id: collection.id } }))
            await navigate({ to: "/", replace: true })
            await refresh("collections")
            say(`« ${collection.name} » est supprimée`)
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
    <Empty title="Cette collection n'existe pas ou ne vous est pas ouverte">
      <Link to="/" className="btn primary" onClick={() => localStorage.removeItem("obstilidraw-collection")}><span>Voir mes dessins</span></Link>
    </Empty>
  )
}
