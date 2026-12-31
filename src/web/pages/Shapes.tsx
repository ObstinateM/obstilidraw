import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { allows, type Library, type LibraryItem } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { cloneElements } from "../editor/excalidraw.ts"
import { collections, libraries, refresh, useMe } from "../queries.ts"
import { Ask, Button, Dialog, Empty, Menu, Tag, useSay } from "../ui.tsx"
import { homeCollection, useChange, useImport, useNewDrawing } from "./actions.tsx"
import { PageHead, Problem, saveBlob } from "./parts.tsx"
import { Preview, repaired } from "./Preview.tsx"

const nameOf = (item: LibraryItem) => (item.name === "" ? "Sans nom" : item.name)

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
        title="Renommer la forme"
        field="Nom"
        initial={item.name}
        action="Renommer"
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
        title={`Supprimer « ${nameOf(item)} » ?`}
        text={library.shared ? "Elle disparaît pour toute l'équipe. Les dessins qui l'utilisent ne changent pas." : "Les dessins qui l'utilisent ne changent pas."}
        action="Supprimer"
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
          {edits && <Button icon="trash" kind="danger" onClick={() => setStep("remove")}>Supprimer</Button>}
          {edits && <Button icon="pen" onClick={() => setStep("rename")}>Renommer</Button>}
          {home !== undefined && (
            <Button
              kind="primary"
              busy={create.isPending}
              onClick={async () => create.mutate({ in: home, title: nameOf(item), elements: await repaired(cloneElements(await repaired(item.elements))) })}
            >
              Utiliser dans un nouveau dessin
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}

const ShapeBones = () => (
  <div className="series bones" role="status">
    <span className="sr">Chargement</span>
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
    say(shared ? `Toute l'équipe voit « ${library.name} »` : `« ${library.name} » est privée`))
  const close = () => setDialog(null)

  return (
    <section className="series" aria-label={library.name}>
      <header>
        <h2>{library.name}</h2>
        {library.shared ? <Tag>Équipe</Tag> : <Tag tone="neutral">Privé</Tag>}
        {!library.mine && <span className="muted small">de {library.owner}</span>}
        <span className="row push">
          {manages && (library.shared
            ? <Button onClick={() => setDialog("rights")}>Gérer les droits</Button>
            : <Button icon="share" busy={share.isPending} onClick={() => share.mutate(true)}>Partager à l'équipe</Button>)}
          <Menu
            label={`Actions sur la série ${library.name}`}
            items={[
              { label: "Exporter .excalidrawlib", icon: "dl", onPick: () => exportLibrary(library) },
              ...(manages
                ? [
                  { label: "Renommer", icon: "pen", onPick: () => setDialog("rename") },
                  { label: "Supprimer", icon: "trash", danger: true, onPick: () => setDialog("remove") }
                ] as const
                : [])
            ]}
          />
        </span>
      </header>
      {library.items.length === 0
        ? <p className="muted">Cette série est vide. Gardez-y une forme depuis l'éditeur.</p>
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
          title={`Droits sur « ${library.name} »`}
          text="Toute l'équipe voit cette série, et les personnes qui dessinent peuvent y ajouter, renommer ou supprimer des formes. Si vous la rendez privée, seule la personne qui l'a créée la verra encore."
          action="Rendre privée"
          onDone={() => share.mutateAsync(false).catch(() => undefined)}
          onClose={close}
        />
      )}
      {dialog === "rename" && (
        <Ask
          title="Renommer la série"
          field="Nom"
          initial={library.name}
          action="Renommer"
          onDone={async (name) => {
            await run(api.libraries.update({ params, payload: { name } }))
            await refresh("libraries")
          }}
          onClose={close}
        />
      )}
      {dialog === "remove" && (
        <Ask
          title={`Supprimer « ${library.name} » ?`}
          text={`La série et ses formes disparaissent${library.shared ? " pour toute l'équipe" : ""}. Les dessins qui les utilisent ne changent pas.`}
          action="Supprimer"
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
      <Button icon="dl" busy={importing.busy} onClick={importing.pick}>Importer .excalidrawlib</Button>
      <Button icon="plus" kind="primary" onClick={() => setCreating(true)}>Nouvelle série</Button>
    </>
  )
  return (
    <main className="main narrow">
      <PageHead title="Formes" echo actions={actions}>
        Retrouvez-les dans l'éditeur, ou cliquez sur une forme pour l'essayer.
      </PageHead>
      {all.data === undefined && (all.isError ? <Problem error={all.error} retry={all.refetch} /> : <ShapeBones />)}
      {all.data?.length === 0 && (
        <Empty title="Aucune forme pour l'instant">
          <p>Créez une série puis gardez-y des formes depuis l'éditeur, ou importez un fichier .excalidrawlib.</p>
        </Empty>
      )}
      {all.data?.map((l) => <Series key={l.id} library={l} />)}
      {importing.ui}
      {creating && (
        <Ask
          title="Nouvelle série"
          text="Elle est privée au départ. Vous pourrez la partager à l'équipe ensuite."
          field="Nom"
          action="Créer"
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
