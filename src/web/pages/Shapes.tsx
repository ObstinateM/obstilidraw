import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { allows, type Library, type LibraryItem } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { quoted, t } from "../i18n.ts"
import { cloneElements } from "../editor/excalidraw.ts"
import { collections, libraries, refresh, useMe, workspaces } from "../queries.ts"
import { Ask, Button, Dialog, Empty, Menu, Select, Tag, useSay } from "../ui.tsx"
import { homeCollection, useChange, useImport, useNewDrawing } from "./actions.tsx"
import { PageHead, Problem, saveBlob, workspaceName } from "./parts.tsx"
import { Preview, repaired } from "./Preview.tsx"

const nameOf = (item: LibraryItem) => (item.name === "" ? t("No name") : item.name)

const exportLibrary = (library: Library) =>
  saveBlob(
    new Blob([JSON.stringify({
      type: "excalidrawlib",
      version: 2,
      source: "obstilidraw",
      libraryItems: library.items.map((i) => ({ id: i.id, status: "published", created: 1, name: i.name, elements: i.elements }))
    })], { type: "application/vnd.excalidrawlib+json" }),
    `${library.name}.excalidrawlib`
  )

const Shape = ({ item, library, edits, onClose }: {
  readonly item: LibraryItem
  readonly library: Library
  readonly edits: boolean
  readonly onClose: () => void
}) => {
  const { personalCollectionId } = useMe()
  const all = useQuery(collections)
  const [step, setStep] = useState<"look" | "rename" | "remove">("look")
  const create = useNewDrawing()
  const mine = (all.data ?? []).filter((c) => allows(c.access, "edit"))
  const home = homeCollection(mine) ?? mine.find((c) => c.id === personalCollectionId)
  const params = { id: library.id, item: item.id }

  if (step === "rename") {
    return (
      <Ask
        title={t("Rename the shape")}
        field={t("Name")}
        initial={item.name}
        action={t("Rename")}
        onDone={async (name) => {
          await run(api.libraries.renameItem({ params, payload: { name } }))
          await refresh("libraries")
        }}
        onClose={onClose}
      />
    )
  }
  if (step === "remove") {
    return (
      <Ask
        title={t("Delete {title}?", { title: quoted(nameOf(item)) })}
        text={library.workspace !== null ? t("It goes away for everybody. Drawings that use it do not change.") : t("Drawings that use it do not change.")}
        action={t("Delete")}
        danger
        onDone={async () => {
          await run(api.libraries.removeItem({ params }))
          await refresh("libraries")
        }}
        onClose={onClose}
      />
    )
  }
  return (
    <Dialog title={nameOf(item)} onClose={onClose}>
      <div className="dialog-body shape-look">
        <Preview id={item.id} elements={item.elements} alt={nameOf(item)} />
        <div className="dialog-actions">
          {edits && <Button icon="trash" kind="danger" onClick={() => setStep("remove")}>{t("Delete")}</Button>}
          {edits && <Button icon="pen" onClick={() => setStep("rename")}>{t("Rename")}</Button>}
          {home !== undefined && (
            <Button
              kind="primary"
              busy={create.isPending}
              onClick={async () => create.mutate({ in: home, title: nameOf(item), elements: await repaired(cloneElements(await repaired(item.elements))) })}
            >
              {t("Use in a new drawing")}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}

const ShapeBones = () => (
  <div className="series bones" role="status">
    <span className="sr">{t("Loading")}</span>
    <div className="shape-grid" aria-hidden="true">{["a", "b", "c", "d"].map((k) => <span key={k} className="bone shape-bone" />)}</div>
  </div>
)

/** A library is open to one workspace, or to nobody else. */
const Rights = ({ library, onClose }: { readonly library: Library; readonly onClose: () => void }) => {
  const { user } = useMe()
  const say = useSay()
  const places = (useQuery(workspaces).data ?? []).filter((w) => allows(w.access, "edit") || w.id === library.workspace?.id)
  const share = useChange(
    (workspaceId: string | null) => run(api.libraries.update({ params: { id: library.id }, payload: { workspaceId } })),
    ["libraries"],
    (_, id) => {
      const to = places.find((w) => w.id === id)
      say(to === undefined
        ? t("{title} is private", { title: quoted(library.name) })
        : t("{title} is open to {place}", { title: quoted(library.name), place: quoted(workspaceName(to, user.id)) }))
    }
  )
  return (
    <Dialog title={t("Access to {title}", { title: quoted(library.name) })} onClose={onClose}>
      <div className="dialog-body">
        <p className="muted">{t("The people of the workspace see this library, and those who can edit add, rename or delete shapes in it.")}</p>
        <Select
          label={t("Who sees this library")}
          className="select full"
          value={library.workspace?.id ?? ""}
          disabled={share.isPending}
          options={[["", t("Only me")], ...places.map((w) => [w.id, workspaceName(w, user.id)] as const)]}
          onPick={(id) => share.mutate(id === "" ? null : id)}
        />
        <div className="dialog-actions"><Button onClick={onClose}>{t("Close")}</Button></div>
      </div>
    </Dialog>
  )
}

const Series = ({ library }: { readonly library: Library }) => {
  const { user } = useMe()
  const [dialog, setDialog] = useState<"rename" | "remove" | "rights" | null>(null)
  const [shape, setShape] = useState<LibraryItem | null>(null)
  const params = { id: library.id }
  const manages = library.mine
  const fills = allows(library.access, "edit")
  const close = () => setDialog(null)

  return (
    <section className="series" aria-label={library.name}>
      <header>
        <h2>{library.name}</h2>
        {library.workspace !== null ? <Tag>{workspaceName(library.workspace, user.id)}</Tag> : <Tag tone="neutral">{t("Private")}</Tag>}
        {!library.mine && <span className="muted small">{t("by {name}", { name: library.owner })}</span>}
        <span className="row push">
          {manages && <Button icon="share" onClick={() => setDialog("rights")}>{t("Share")}</Button>}
          <Menu
            label={t("Actions on the library {name}", { name: library.name })}
            items={[
              { label: t("Export .excalidrawlib"), icon: "dl", onPick: () => exportLibrary(library) },
              ...(manages
                ? [
                  { label: t("Rename"), icon: "pen", onPick: () => setDialog("rename") },
                  { label: t("Delete"), icon: "trash", danger: true, onPick: () => setDialog("remove") }
                ] as const
                : [])
            ]}
          />
        </span>
      </header>
      {library.items.length === 0
        ? <p className="muted">{t("This library is empty. Keep a shape in it from the editor.")}</p>
        : (
          <div className="shape-grid">
            {library.items.map((item) => (
              <button key={item.id} type="button" className="lift" onClick={() => setShape(item)}>
                <Preview id={item.id} elements={item.elements} />
                <span className="clip">{nameOf(item)}</span>
              </button>
            ))}
          </div>
        )}
      {shape !== null && <Shape item={shape} library={library} edits={fills} onClose={() => setShape(null)} />}
      {dialog === "rights" && <Rights library={library} onClose={close} />}
      {dialog === "rename" && (
        <Ask
          title={t("Rename the library")}
          field={t("Name")}
          initial={library.name}
          action={t("Rename")}
          onDone={async (name) => {
            await run(api.libraries.update({ params, payload: { name } }))
            await refresh("libraries")
          }}
          onClose={close}
        />
      )}
      {dialog === "remove" && (
        <Ask
          title={t("Delete {title}?", { title: quoted(library.name) })}
          text={library.workspace !== null
            ? t("The library and its shapes go away for everybody. Drawings that use them do not change.")
            : t("The library and its shapes go away. Drawings that use them do not change.")}
          action={t("Delete")}
          danger
          onDone={async () => {
            await run(api.libraries.remove({ params }))
            await refresh("libraries")
          }}
          onClose={close}
        />
      )}
    </section>
  )
}

export const ShapesPage = () => {
  const all = useQuery(libraries)
  const importing = useImport(undefined, ".excalidrawlib")
  const [creating, setCreating] = useState(false)
  const actions = (
    <>
      <Button icon="dl" busy={importing.busy} onClick={importing.pick}>{t("Import .excalidrawlib")}</Button>
      <Button icon="plus" kind="primary" onClick={() => setCreating(true)}>{t("New library")}</Button>
    </>
  )
  return (
    <main className="main narrow">
      <PageHead title={t("Shapes")} echo actions={actions}>
        {t("Find them in the editor, or click a shape to try it.")}
      </PageHead>
      {all.data === undefined && (all.isError ? <Problem error={all.error} retry={all.refetch} /> : <ShapeBones />)}
      {all.data?.length === 0 && (
        <Empty title={t("No shapes yet")}>
          <p>{t("Create a library then keep shapes in it from the editor, or import an .excalidrawlib file.")}</p>
        </Empty>
      )}
      {all.data?.map((l) => <Series key={l.id} library={l} />)}
      {importing.ui}
      {creating && (
        <Ask
          title={t("New library")}
          text={t("It is private at first. You can share it with a workspace later.")}
          field={t("Name")}
          action={t("Create")}
          onDone={async (name) => {
            await run(api.libraries.create({ payload: { name, items: [] } }))
            await refresh("libraries")
          }}
          onClose={() => setCreating(false)}
        />
      )}
    </main>
  )
}
