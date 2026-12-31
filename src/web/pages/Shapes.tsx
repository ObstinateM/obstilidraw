import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { allows, type Library, type LibraryItem } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { quoted, t } from "../i18n.ts"
import { cloneElements } from "../editor/excalidraw.ts"
import { collections, libraries, refresh, useMe } from "../queries.ts"
import { Ask, Button, Dialog, Empty, Menu, Tag, useSay } from "../ui.tsx"
import { homeCollection, useChange, useImport, useNewDrawing } from "./actions.tsx"
import { PageHead, Problem, saveBlob } from "./parts.tsx"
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
        text={library.shared ? t("It goes away for the whole team. Drawings that use it do not change.") : t("Drawings that use it do not change.")}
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

const Series = ({ library }: { readonly library: Library }) => {
  const { user } = useMe()
  const say = useSay()
  const [dialog, setDialog] = useState<"rename" | "remove" | "rights" | null>(null)
  const [shape, setShape] = useState<LibraryItem | null>(null)
  const params = { id: library.id }
  const manages = library.mine || user.role === "admin"
  const fills = manages || user.role === "edit"
  const share = useChange((shared: boolean) => run(api.libraries.update({ params, payload: { shared } })), ["libraries"], (_, shared) =>
    say(shared ? t("The whole team sees {title}", { title: quoted(library.name) }) : t("{title} is private", { title: quoted(library.name) })))
  const close = () => setDialog(null)

  return (
    <section className="series" aria-label={library.name}>
      <header>
        <h2>{library.name}</h2>
        {library.shared ? <Tag>{t("Team")}</Tag> : <Tag tone="neutral">{t("Private")}</Tag>}
        {!library.mine && <span className="muted small">{t("by {name}", { name: library.owner })}</span>}
        <span className="row push">
          {manages && (library.shared
            ? <Button onClick={() => setDialog("rights")}>{t("Manage access")}</Button>
            : <Button icon="share" busy={share.isPending} onClick={() => share.mutate(true)}>{t("Share with the team")}</Button>)}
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
      {dialog === "rights" && (
        <Ask
          title={t("Access to {title}", { title: quoted(library.name) })}
          text={t("The whole team sees this library, and people who draw can add, rename or delete shapes in it. If you make it private, only the person who created it will still see it.")}
          action={t("Make private")}
          onDone={() => share.mutateAsync(false).catch(() => undefined)}
          onClose={close}
        />
      )}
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
          text={library.shared
            ? t("The library and its shapes go away for the whole team. Drawings that use them do not change.")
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
          text={t("It is private at first. You can share it with the team later.")}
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
