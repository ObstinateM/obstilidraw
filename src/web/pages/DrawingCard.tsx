import { useQuery } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import { useState } from "react"
import { ShareDialog } from "../editor/ShareDialog.tsx"
import { allows, type Collection, type DrawingSummary, type Person } from "../../shared/Domain.ts"
import { api, run, urlOf } from "../api.ts"
import { ago } from "../format.ts"
import { named, plural, quoted, t } from "../i18n.ts"
import { forgetDrawing, type LocalDrawing } from "../offline.ts"
import { collections, refresh, useMe } from "../queries.ts"
import { useTheme } from "../theme.ts"
import { Ask, Avatars, Button, Dialog, Menu, type MenuItem, Name, Tag, useContextMenu, useSay } from "../ui.tsx"
import { editLists, LISTS, titleOf, useChange, useMoveDrawing } from "./actions.tsx"
import { letGo, take, takes, useDragged } from "./drag.tsx"
import { downloadAs, isWaiting, placeOf, useSmall } from "./parts.tsx"
import { Preview } from "./Preview.tsx"

const Thumbnail = ({ drawing, local }: { readonly drawing: DrawingSummary; readonly local: LocalDrawing | undefined }) => {
  const dark = useTheme() === "dark"
  const [failed, setFailed] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const url = urlOf(`/drawings/${drawing.id}/thumbnail.png`, { rev: drawing.rev, dark: dark ? 1 : undefined })
  if (local?.isNew === true) {
    return local.elements.length > 0 && <Preview id={`${local.id}:${local.at}`} elements={local.elements.filter((e) => !e.isDeleted)} />
  }
  // Shown once it is complete. The previous picture stays meanwhile, so that an edit does not make the card blink.
  return failed !== url && (
    <img
      src={url}
      alt=""
      loading="lazy"
      draggable={false}
      className={ready ? "arrived" : "arriving"}
      onLoad={() => setReady(true)}
      onError={() => setFailed(url)}
    />
  )
}

const names = (people: ReadonlyArray<Person>, me: string): string => {
  const [first, ...rest] = people.toSorted((a, b) => Number(b.id === me) - Number(a.id === me)).map((p) => (p.id === me ? t("you") : p.name))
  return rest.length === 0 ? first ?? "" : rest.length === 1 ? t("{a} and {b}", { a: first ?? "", b: rest[0] ?? "" }) : t("{name} and {n} others", { name: first ?? "", n: rest.length })
}

/** Holds the place of a card while the list is on its way. */
export const CardBones = ({ count = 8 }: { readonly count?: number }) => (
  <div className="grid" role="status">
    <span className="sr">{t("Loading")}</span>
    {Array.from({ length: count }, (_, i) => (
      <div key={i} className="card" aria-hidden="true">
        <div className="bones">
          <span className="sheet bone" />
          <span className="card-foot"><span className="grow stack tight"><span className="bone line-1" /><span className="bone line-2" /></span></span>
        </div>
      </div>
    ))}
  </div>
)

const Move = ({ drawing, onClose }: { readonly drawing: DrawingSummary; readonly onClose: () => void }) => {
  const { user } = useMe()
  const all = useQuery(collections)
  const move = useMoveDrawing()
  const open = (all.data ?? []).filter((c) => takes(c, drawing))
  const [to, setTo] = useState<Collection | null>(null)
  return (
    <Dialog title={t("Move {title}", { title: titleOf(drawing) })} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (to !== null) move.mutate({ id: drawing.id, to }, { onSuccess: onClose })
        }}
      >
        {open.length === 0
          ? <p className="muted">{t("There is no other collection where you can draw.")}</p>
          : (
            <fieldset className="choices">
              <legend>{t("To the collection")}</legend>
              {open.map((c) => (
                <label key={c.id}>
                  <input type="radio" name="collection" checked={to?.id === c.id} onChange={() => setTo(c)} />
                  <span>{placeOf(c, user.id)}</span>
                </label>
              ))}
            </fieldset>
          )}
        {open.some((c) => c.workspace.id !== drawing.workspace.id) && (
          <p className={`muted ${to === null || to.workspace.id === drawing.workspace.id ? "hushed" : ""}`}>{t("This is another workspace: its people will open the drawing, and those of the present one no longer will.")}</p>
        )}
        <div className="dialog-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" kind="primary" busy={move.isPending} disabled={to === null}>{t("Move")}</Button>
        </div>
      </form>
    </Dialog>
  )
}

const FORMATS = [
  ["excalidraw", t(".excalidraw file"), t("Opens in Obstilidraw or Excalidraw and stays editable, images included.")],
  ["png", t("PNG image"), t("For a document, a presentation or a chat.")],
  ["svg", t("SVG image"), t("Stays sharp at any size.")]
] as const

const Export = ({ drawing, onClose }: { readonly drawing: DrawingSummary; readonly onClose: () => void }) => {
  const say = useSay()
  const save = useChange(
    (format: string) => downloadAs(urlOf(`/drawings/${drawing.id}/export.${format}`), `${drawing.title}.${format}`),
    [],
    (_, format) => {
      onClose()
      say(t("{name} is in your downloads", { name: quoted(`${drawing.title}.${format}`) }))
    }
  )
  return (
    <Dialog title={t("Export {title}", { title: titleOf(drawing) })} onClose={onClose}>
      <div className="dialog-body formats">
        {FORMATS.map(([format, name, use]) => (
          <div key={format} className="line">
            <div className="grow"><strong>{name}</strong><div className="muted small">{use}</div></div>
            <Button
              icon="dl"
              aria-label={t("Download: {name}", { name })}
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
  const navigate = useNavigate()
  const [dialog, setDialog] = useState<"share" | "move" | "export" | "forget" | "leave" | null>(null)
  const [renaming, setRenaming] = useState(false)
  const held = useDragged()?.id === drawing.id
  const close = () => setDialog(null)
  const params = { id: drawing.id }

  const restore = useChange(() => run(api.drawings.untrash({ params })), LISTS, () => say(t("{title} is back", { title: titleOf(drawing) })),
    { busy: () => t("Bringing back {title}", { title: titleOf(drawing) }) })
  const trash = useChange(() => run(api.drawings.trash({ params })), LISTS, () =>
    say(t("{title} is in the trash", { title: titleOf(drawing) }), { label: t("Undo"), run: () => restore.mutate() }), { now: () => editLists(drawing.id, null) })
  const copy = useChange(() => run(api.drawings.copy({ params })), LISTS, (made) =>
    say(t("{title} is in {place}", { title: titleOf(made), place: named(made.collectionName) }), {
      label: t("Open"),
      run: () => void navigate({ to: "/d/$id", params: { id: made.id }, search: {} })
    }), { busy: () => t("Copying {title}", { title: titleOf(drawing) }) })

  const rename = useChange((title: string) => run(api.drawings.update({ params, payload: { title } })), ["drawings", "recent"], undefined,
    { now: (title) => editLists(drawing.id, { title }) })

  const onlyHere = local?.isNew === true
  const edits = allows(drawing.access, "edit")
  const moves = allows(drawing.workspaceAccess, "edit")
  const tidies = moves || allows(drawing.access, "manage")
  const items: ReadonlyArray<MenuItem> = onlyHere
    ? [{ label: t("Delete from this device"), icon: "trash", danger: true, onPick: () => setDialog("forget") }]
    : [
      ...(edits ? [{ label: t("Rename"), icon: "pen", onPick: () => setRenaming(true) } as const, { label: t("Share"), icon: "share", onPick: () => setDialog("share") } as const] : []),
      { label: t("Duplicate"), icon: "copy", onPick: () => copy.mutate() },
      ...(moves ? [{ label: t("Move"), icon: "move", onPick: () => setDialog("move") } as const] : []),
      { label: t("Export"), icon: "dl", onPick: () => setDialog("export") },
      ...(tidies ? [{ label: t("Move to trash"), icon: "trash", danger: true, onPick: () => trash.mutate() } as const] : []),
      ...(drawing.workspaceAccess === null ? [{ label: t("Leave this drawing"), icon: "out", danger: true, onPick: () => setDialog("leave") } as const] : [])
    ]

  const live = drawing.live.length > 0
  const waiting = local !== undefined && isWaiting(local)
  // One already knows one was there.
  const others = drawing.people.filter((p) => p.id !== user.id)
  const state = waiting
    ? t("Waiting to be sent")
    : under ?? (live
      ? t("Opened by {names}", { names: names(drawing.live, user.id) })
      : small && local !== undefined ? t("Available offline") : t("Edited {when}", { when: ago(drawing.updatedAt) }))

  const label = t("Actions on {title}", { title: titleOf(drawing) })
  const context = useContextMenu(label, [
    { label: t("Open in a new tab"), icon: "arrow", onPick: () => void window.open(`/d/${drawing.id}`, "_blank", "noopener") },
    ...items
  ])
  return (
    <article
      className={`card ${copy.isPending ? "busy" : ""} ${held ? "held" : ""}`}
      style={{ viewTransitionName: `card-${drawing.id}` }}
      draggable={moves && !onlyHere && !renaming}
      onDragStart={(e) => take(e, drawing)}
      onDragEnd={letGo}
      {...context.on}
    >
      {/* It covers the whole card, under the title and the actions. */}
      <Link to="/d/$id" params={params} search={{}} draggable={false} aria-label={`${drawing.title}, ${state}`}>
        <span className="sheet lift"><Thumbnail drawing={drawing} local={local} /></span>
      </Link>
      <div className="card-foot">
          <div className="grow">
            <strong><Name label={t("Name of the drawing")} value={drawing.title} editing={renaming} onEdit={edits && !onlyHere ? setRenaming : undefined} onDone={(title) => rename.mutate(title)} /></strong>
            <span className={`small clip ${live && !waiting && under === undefined ? "state-live" : "muted"}`}>{state}</span>
          </div>
          {drawing.mentions > 0 && <Tag>{plural(drawing.mentions, "{n} mention", "{n} mentions")}</Tag>}
          <Link to="/d/$id" params={params} search={{}} draggable={false} tabIndex={-1} className="card-faces">
            <Avatars people={others} live={drawing.live} size={26} max={3} note={t("On this drawing right now")} />
          </Link>
      </div>
      <Menu label={label} items={items} />
      {context.menu}
      {dialog === "share" && <ShareDialog drawing={drawing} user={user} onClose={close} />}
      {dialog === "move" && <Move drawing={drawing} onClose={close} />}
      {dialog === "export" && <Export drawing={drawing} onClose={close} />}
      {dialog === "leave" && (
        <Ask
          title={t("Leave {title}?", { title: titleOf(drawing) })}
          text={t("It will no longer be in your lists, unless somebody invites you again.")}
          action={t("Leave")}
          danger
          onDone={async () => {
            await run(api.sharing.removeMember({ params: { ...params, user: user.id } }))
            await refresh(...LISTS)
          }}
          onClose={close}
        />
      )}
      {dialog === "forget" && (
        <Ask
          title={t("Delete {title}?", { title: titleOf(drawing) })}
          text={t("This drawing only exists on this device: it has not been sent to the server yet, and it will not go through the trash.")}
          action={t("Delete")}
          danger
          onDone={() => forgetDrawing(drawing.id)}
          onClose={close}
        />
      )}
    </article>
  )
}
