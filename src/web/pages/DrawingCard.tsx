import { Link } from "@tanstack/react-router"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { allows, type Collection, type DrawingSummary } from "../../shared/Domain.ts"
import { api, run, urlOf } from "../api.ts"
import { ago, plural } from "../format.ts"
import { forgetDrawing, type LocalDrawing } from "../offline.ts"
import { collections, refresh, useMe } from "../queries.ts"
import { useTheme } from "../theme.ts"
import { Ask, Avatars, Button, Dialog, Menu, type MenuItem, Tag, useSay } from "../ui.tsx"
import { LISTS, titleOf, useChange, useMoveDrawing } from "./actions.tsx"
import { downloadAs, isWaiting, useSmall } from "./parts.tsx"
import { Preview } from "./Preview.tsx"

export const DRAWING_TYPE = "application/x-obstilidraw-drawing"

const Thumbnail = ({ drawing, local }: { readonly drawing: DrawingSummary; readonly local: LocalDrawing | undefined }) => {
  const dark = useTheme() === "dark"
  const [failed, setFailed] = useState<string | null>(null)
  const url = urlOf(`/drawings/${drawing.id}/thumbnail.png`, { rev: drawing.rev, dark: dark ? 1 : undefined })
  if (local?.isNew === true) {
    return local.elements.length > 0 && <Preview id={`${local.id}:${local.at}`} elements={local.elements.filter((e) => !e.isDeleted)} />
  }
  return failed !== url && <img src={url} alt="" loading="lazy" draggable={false} onError={() => setFailed(url)} />
}

const Move = ({ drawing, onClose }: { readonly drawing: DrawingSummary; readonly onClose: () => void }) => {
  const all = useQuery(collections)
  const move = useMoveDrawing()
  const open = (all.data ?? []).filter((c) => c.id !== drawing.collectionId && allows(c.access, "edit"))
  const [to, setTo] = useState<Collection | null>(null)
  return (
    <Dialog title={`Déplacer ${titleOf(drawing)}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (to !== null) move.mutate({ id: drawing.id, to }, { onSuccess: onClose })
        }}
      >
        {open.length === 0
          ? <p className="muted">Il n'y a pas d'autre collection où vous pouvez dessiner.</p>
          : (
            <fieldset className="choices">
              <legend>Vers la collection</legend>
              {open.map((c) => (
                <label key={c.id}>
                  <input type="radio" name="collection" checked={to?.id === c.id} onChange={() => setTo(c)} />
                  <span>{c.name}</span>
                </label>
              ))}
            </fieldset>
          )}
        <p className="muted small">Les personnes qui ont accès au dessin changent avec la collection.</p>
        <div className="dialog-actions">
          <Button onClick={onClose}>Annuler</Button>
          <Button type="submit" kind="primary" busy={move.isPending} disabled={to === null}>Déplacer</Button>
        </div>
      </form>
    </Dialog>
  )
}

const FORMATS = [
  ["excalidraw", "Fichier .excalidraw", "Se rouvre et se modifie dans Obstilidraw ou dans Excalidraw, images comprises."],
  ["png", "Image PNG", "Pour un document, une présentation ou une messagerie."],
  ["svg", "Image SVG", "Reste nette à toutes les tailles."]
] as const

const Export = ({ drawing, onClose }: { readonly drawing: DrawingSummary; readonly onClose: () => void }) => {
  const save = useChange(
    (format: string) => downloadAs(urlOf(`/drawings/${drawing.id}/export.${format}`), `${drawing.title}.${format}`), [], onClose
  )
  return (
    <Dialog title={`Exporter ${titleOf(drawing)}`} onClose={onClose}>
      <div className="dialog-body formats">
        {FORMATS.map(([format, name, use]) => (
          <div key={format} className="line">
            <div className="grow"><strong>{name}</strong><div className="muted small">{use}</div></div>
            <Button
              icon="dl"
              aria-label={`Télécharger : ${name}`}
              busy={save.isPending && save.variables === format}
              disabled={save.isPending}
              onClick={() => save.mutate(format)}
            />
          </div>
        ))}
      </div>
    </Dialog>
  )
}

export const DrawingCard = ({ drawing, local, under }: {
  readonly drawing: DrawingSummary
  readonly local: LocalDrawing | undefined
  /** Replaces the date, for instance by the name of the collection. */
  readonly under?: string
}) => {
  const { user } = useMe()
  const say = useSay()
  const small = useSmall()
  const [dialog, setDialog] = useState<"rename" | "move" | "export" | "forget" | null>(null)
  const close = () => setDialog(null)
  const params = { id: drawing.id }

  const restore = useChange(() => run(api.drawings.untrash({ params })), LISTS, () => say(`${titleOf(drawing)} est de retour`))
  const trash = useChange(() => run(api.drawings.trash({ params })), LISTS, () =>
    say(`${titleOf(drawing)} est à la corbeille`, { label: "Annuler", run: () => restore.mutate() }))
  const copy = useChange(() => run(api.drawings.copy({ params })), LISTS, (made) =>
    say(`${titleOf(made)} est dans ${made.collectionName}`))

  const onlyHere = local?.isNew === true
  const edits = allows(drawing.access, "edit")
  const items: ReadonlyArray<MenuItem> = onlyHere
    ? [{ label: "Supprimer de cet appareil", icon: "trash", danger: true, onPick: () => setDialog("forget") }]
    : [
      ...(edits ? [{ label: "Renommer", icon: "pen", onPick: () => setDialog("rename") } as const] : []),
      ...(user.role !== "read" ? [{ label: "Dupliquer", icon: "copy", onPick: () => copy.mutate() } as const] : []),
      ...(edits ? [{ label: "Déplacer", icon: "move", onPick: () => setDialog("move") } as const] : []),
      { label: "Exporter", icon: "dl", onPick: () => setDialog("export") },
      ...(edits ? [{ label: "Mettre à la corbeille", icon: "trash", danger: true, onPick: () => trash.mutate() } as const] : [])
    ]

  const state = local !== undefined && isWaiting(local)
    ? "À envoyer"
    : under ?? (drawing.live > 0
      ? "Ouvert en ce moment"
      : small && local !== undefined ? "Disponible hors ligne" : `Modifié ${ago(drawing.updatedAt)}`)

  return (
    <article
      className="card"
      draggable={edits && !onlyHere}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAWING_TYPE, drawing.id)
        e.dataTransfer.effectAllowed = "move"
      }}
    >
      <Link to="/d/$id" params={params} search={{}} draggable={false}>
        <span className="sheet"><Thumbnail drawing={drawing} local={local} /></span>
        <span className="card-foot">
          <span className="grow">
            <strong className="clip">{drawing.title}</strong>
            <span className="muted small">{state}</span>
          </span>
          {drawing.mentions > 0 && <Tag>{plural(drawing.mentions, "mention")}</Tag>}
          <Avatars people={drawing.people} size={26} />
        </span>
      </Link>
      <Menu label={`Actions sur ${titleOf(drawing)}`} items={items} />
      {dialog === "rename" && (
        <Ask
          title="Renommer le dessin"
          field="Nom"
          initial={drawing.title}
          action="Renommer"
          onDone={async (title) => {
            await run(api.drawings.update({ params, payload: { title } }))
            await refresh("drawings", "recent")
          }}
          onClose={close}
        />
      )}
      {dialog === "move" && <Move drawing={drawing} onClose={close} />}
      {dialog === "export" && <Export drawing={drawing} onClose={close} />}
      {dialog === "forget" && (
        <Ask
          title={`Supprimer ${titleOf(drawing)} ?`}
          text="Ce dessin n'existe que sur cet appareil : il n'a pas encore été envoyé au serveur et ne passera pas par la corbeille."
          action="Supprimer"
          danger
          onDone={() => forgetDrawing(drawing.id)}
          onClose={close}
        />
      )}
    </article>
  )
}
