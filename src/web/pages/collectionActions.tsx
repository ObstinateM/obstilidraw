import { useLocation, useNavigate } from "@tanstack/react-router"
import { useState } from "react"
import { allows, type Collection } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { quoted, t } from "../i18n.ts"
import { client, collections, refresh } from "../queries.ts"
import { Ask, type MenuItem, useSay } from "../ui.tsx"
import { useChange, useNewDrawing } from "./actions.tsx"
import { WorkspaceDialog } from "./Workspace.tsx"

/** What can be done to a collection, from its page and from the navigation. Render `ui` once. */
export const useCollectionActions = (collection: Collection) => {
  const say = useSay()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [dialog, setDialog] = useState<"people" | "remove" | null>(null)
  const [renaming, setRenaming] = useState(false)
  const create = useNewDrawing()
  const params = { id: collection.id }
  const rename = useChange((name: string) => run(api.collections.update({ params, payload: { name } })), ["collections", "drawings", "recent"], undefined, {
    now: (name) => client.setQueryData(collections.queryKey, (all) => all?.map((c) => (c.id === collection.id ? { ...c, name } : c)))
  })
  const edits = allows(collection.access, "edit")
  const close = () => setDialog(null)

  const people: MenuItem = { label: allows(collection.access, "manage") ? t("Invite") : t("People"), icon: "people", onPick: () => setDialog("people") }
  const changes: ReadonlyArray<MenuItem> = edits && !collection.personal
    ? [
      { label: t("Rename"), icon: "pen", onPick: () => setRenaming(true) },
      { label: t("Delete"), icon: "trash", danger: true, onPick: () => setDialog("remove") }
    ]
    : []
  return {
    create,
    people,
    changes,
    /** Everything, for a click with the right button. */
    all: [
      { label: t("Open in a new tab"), icon: "arrow", onPick: () => void window.open(`/c/${collection.id}`, "_blank", "noopener") },
      ...(edits ? [{ label: t("New drawing"), icon: "plus", onPick: () => create.mutate({ in: collection }) } as const] : []),
      people,
      ...changes
    ] as ReadonlyArray<MenuItem>,
    name: {
      label: t("Name of the collection"),
      value: collection.name,
      editing: renaming,
      onEdit: changes.length === 0 ? undefined : setRenaming,
      onDone: (name: string) => rename.mutate(name)
    },
    ui: (
      <>
        {dialog === "people" && <WorkspaceDialog workspace={{ ...collection.workspace, access: collection.access }} onClose={close} />}
        {dialog === "remove" && (
          <Ask
            title={t("Delete {title}?", { title: quoted(collection.name) })}
            text={t("Only an empty collection can be deleted.")}
            action={t("Delete")}
            danger
            onDone={async () => {
              await run(api.collections.remove({ params }))
              if (pathname === `/c/${collection.id}`) await navigate({ to: "/", replace: true })
              await refresh("collections")
              say(t("The collection {title} is deleted", { title: quoted(collection.name) }))
            }}
            onClose={close}
          />
        )}
      </>
    )
  }
}
