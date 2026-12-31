import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router"
import { type ReactNode, useState } from "react"
import type { SearchHit } from "../../shared/Domain.ts"
import { fold } from "../../shared/elements.ts"
import { api, run, urlOf } from "../api.ts"
import { plural } from "../format.ts"
import { collections, people } from "../queries.ts"
import { useTheme } from "../theme.ts"
import { Avatar, Empty, LinkButton, Select } from "../ui.tsx"
import { PageHead, Problem, useSmall } from "./parts.tsx"
import { SearchBox } from "./SearchBox.tsx"

const route = getRouteApi("/signed-in/shell/recherche")

const WHERE = [["", "Partout"], ["titres", "Titres"], ["textes", "Textes dessinés"], ["commentaires", "Commentaires"]] as const
const KINDS = { titres: "title", textes: "text", commentaires: "comment" } as const
const DAYS = [["", "Toutes les dates"], ["7", "7 derniers jours"], ["30", "30 derniers jours"]] as const

/** Marks what matches without minding accents or capitals. Folding can shorten a text, hence the map of positions. */
export const Marked = ({ text, q }: { readonly text: string; readonly q: string }) => {
  const wanted = fold(q.trim())
  if (wanted === "") return text
  let folded = ""
  const from: Array<number> = []
  let at = 0
  for (const char of text) {
    const plain = fold(char)
    for (let i = 0; i < plain.length; i++) from.push(at)
    folded += plain
    at += char.length
  }
  from.push(text.length)
  const out: Array<ReactNode> = []
  let done = 0
  for (let i = folded.indexOf(wanted); i >= 0; i = folded.indexOf(wanted, i + wanted.length)) {
    const start = from[i]!
    const end = from[i + wanted.length]!
    out.push(text.slice(done, start), <mark key={i}>{text.slice(start, end)}</mark>)
    done = end
  }
  return [...out, text.slice(done)]
}

const Picture = ({ hit, q }: { readonly hit: SearchHit; readonly q: string }) => {
  const dark = useTheme() === "dark" ? 1 : undefined
  const [failed, setFailed] = useState(false)
  const url = hit.elementId === null
    ? urlOf(`/drawings/${hit.drawingId}/thumbnail.png`, { rev: hit.rev, dark })
    : urlOf(`/drawings/${hit.drawingId}/crop.png`, { element: hit.elementId, rev: hit.rev, dark })
  return (
    <Link to="/d/$id" params={{ id: hit.drawingId }} search={{ element: hit.elementId ?? undefined }} className="hit">
      <span className={`crop lift ${hit.kind}`}>
        {failed ? <span className="muted">{hit.text}</span> : <img src={url} alt={hit.kind === "text" ? hit.text : ""} loading="lazy" onError={() => setFailed(true)} />}
      </span>
      <strong className="clip">{hit.kind === "title" ? <Marked text={hit.title} q={q} /> : hit.title}</strong>
      <span className="muted">{hit.kind === "title" ? "Titre" : "Texte dessiné"}, {hit.collectionName}</span>
    </Link>
  )
}

const Remark = ({ hit, q }: { readonly hit: SearchHit; readonly q: string }) => (
  <li>
    {hit.author !== null && <Avatar person={hit.author} size={34} named />}
    <div className="grow">
      <strong>Commentaire de {hit.author?.name ?? "quelqu'un"}, {hit.title}</strong>
      <div className="muted"><Marked text={hit.text} q={q} /></div>
    </div>
    <LinkButton to="/d/$id" params={{ id: hit.drawingId }} search={{ panneau: "commentaires" }}>Ouvrir</LinkButton>
  </li>
)

const HitBones = () => (
  <div className="hits bones" role="status">
    <span className="sr">Recherche en cours</span>
    {["a", "b", "c"].map((k) => <span key={k} className="stack tight" aria-hidden="true"><span className="crop bone" /><span className="bone line-1" /></span>)}
  </div>
)

export const SearchPage = () => {
  const search = route.useSearch()
  const navigate = useNavigate()
  const small = useSmall()
  const q = (search.q ?? "").trim()
  const enough = fold(q).length >= 2
  const mine = useQuery(collections)
  const everybody = useQuery(people)
  const where = search.ou !== undefined && search.ou in KINDS ? KINDS[search.ou as keyof typeof KINDS] : undefined
  const days = search.jours === "7" || search.jours === "30" ? Number(search.jours) : undefined
  const query = { q, where, collectionId: search.collection, userId: search.personne, days }
  const found = useQuery({
    queryKey: ["search", query],
    queryFn: () => run(api.drawings.search({ query })),
    enabled: enough,
    placeholderData: keepPreviousData
  })
  const pick = (key: "ou" | "collection" | "personne" | "jours") => (value: string) =>
    navigate({ to: "/recherche", search: { ...search, [key]: value === "" ? undefined : value }, replace: true })

  const hits = enough ? found.data : undefined
  const pictures = hits?.filter((h) => h.kind !== "comment") ?? []
  const remarks = hits?.filter((h) => h.kind === "comment") ?? []
  const title = hits === undefined
    ? "Rechercher"
    : `${hits.length === 0 ? "Aucun résultat" : plural(hits.length, "résultat")} pour « ${q} »`

  return (
    <main className="main narrow">
      {small && <SearchBox />}
      <PageHead title={title}>Dans les titres, les textes dessinés et les commentaires</PageHead>
      <div className="filters">
        <Select label="Où chercher" value={search.ou ?? ""} options={WHERE} onPick={pick("ou")} />
        <Select
          label="Collection"
          value={search.collection ?? ""}
          options={[["", "Toutes les collections"], ...(mine.data ?? []).map((c) => [c.id, c.name] as const)]}
          onPick={pick("collection")}
        />
        <Select
          label="Personne"
          value={search.personne ?? ""}
          options={[["", "Tout le monde"], ...(everybody.data ?? []).map((p) => [p.id, p.name] as const)]}
          onPick={pick("personne")}
        />
        <Select label="Date de modification" value={search.jours ?? ""} options={DAYS} onPick={pick("jours")} />
      </div>
      {!enough && <Empty title="Tapez au moins deux lettres" />}
      {enough && found.isError && <Problem error={found.error} retry={found.refetch} />}
      {enough && found.isPending && <HitBones />}
      {hits?.length === 0 && !found.isError && (
        <Empty title="Rien ne correspond"><p>Essayez un mot plus court, ou enlevez un filtre.</p></Empty>
      )}
      {hits !== undefined && hits.length > 0 && (
        <div aria-busy={found.isPlaceholderData}>
          {pictures.length > 0 && (
            <div className="hits">
              {pictures.map((h) => <Picture key={`${h.drawingId}:${h.elementId}:${h.rev}`} hit={h} q={q} />)}
            </div>
          )}
          {remarks.length > 0 && (
            <ul className="list">
              {remarks.map((h, i) => <Remark key={i} hit={h} q={q} />)}
            </ul>
          )}
        </div>
      )}
    </main>
  )
}
