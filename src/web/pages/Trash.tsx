import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { useState } from "react"
import { allows, type DrawingSummary } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { ago, daysLeft } from "../format.ts"
import { named, plural, t } from "../i18n.ts"
import { refresh, trash, useMe } from "../queries.ts"
import { Ask, Button, Empty, Bones, useSay } from "../ui.tsx"
import { LISTS, titleOf, useChange } from "./actions.tsx"
import { PageHead, placeOf, Problem, Table } from "./parts.tsx"

const KEPT_DAYS = 30

export const TrashPage = () => {
  const { user } = useMe()
  const say = useSay()
  const navigate = useNavigate()
  const all = useQuery(trash)
  const [doomed, setDoomed] = useState<DrawingSummary | "all" | null>(null)
  const restore = useChange((d: DrawingSummary) => run(api.drawings.untrash({ params: { id: d.id } })), LISTS, (_, d) =>
    say(t("{title} is back in {place}", { title: titleOf(d), place: named(d.collectionName) }), {
      label: t("Open"),
      run: () => void navigate({ to: "/d/$id", params: { id: d.id }, search: {} })
    }))
  const rows = all.data ?? []
  // What was thrown away is erased by those who manage its workspace.
  const mine = rows.filter((d) => allows(d.access, "manage"))
  const deletion = (d: DrawingSummary) => {
    if (d.deletedAt === null) return ""
    if (d.deletedBy === null) return ago(d.deletedAt)
    return t("{who}, {when}", { who: d.deletedBy.id === user.id ? t("You") : d.deletedBy.name, when: ago(d.deletedAt) })
  }
  const fromOthers = mine.some((d) => d.deletedBy !== null && d.deletedBy.id !== user.id)

  return (
    <main className="main narrow">
      <PageHead
        title={t("Trash")}
        echo
        actions={<Button kind="danger" icon="trash" disabled={mine.length === 0} onClick={() => setDoomed("all")}>{t("Empty the trash")}</Button>}
      >
        {t("A deleted drawing stays here for {n} days, then goes away with its history.", { n: KEPT_DAYS })}
      </PageHead>
      {all.data === undefined && (all.isError ? <Problem error={all.error} retry={all.refetch} /> : <Bones />)}
      {all.data?.length === 0 && <Empty title={t("The trash is empty")} />}
      {rows.length > 0 && (
        <Table
          label={t("Deleted drawings")}
          columns={[[t("Drawing"), 26], ["Collection", 18], [t("Deleted by"), 22], [t("Gone in"), 16], ["", 18]]}
          rows={rows.map((d) => ({
            key: d.id,
            menu: {
              label: t("Actions on {title}", { title: titleOf(d) }),
              items: [
                { label: t("Restore"), icon: "undo", onPick: () => restore.mutate(d) },
                ...(allows(d.access, "manage") ? [{ label: t("Delete for good"), icon: "trash", danger: true, onPick: () => setDoomed(d) } as const] : [])
              ]
            },
            cells: [
              d.title,
              placeOf({ name: d.collectionName, workspace: d.workspace }, user.id),
              deletion(d),
              d.deletedAt === null ? "" : plural(daysLeft(d.deletedAt, KEPT_DAYS), "{n} day", "{n} days"),
              <span key="actions" className="row">
                <Button
                  icon="undo"
                  busy={restore.isPending && restore.variables.id === d.id}
                  onClick={() => restore.mutate(d)}
                >
                  {t("Restore")}
                </Button>
                {allows(d.access, "manage") && (
                  <Button kind="ghost" icon="close" aria-label={t("Delete {title} for good", { title: titleOf(d) })} onClick={() => setDoomed(d)} />
                )}
              </span>
            ]
          }))}
        />
      )}
      {doomed === "all" && (
        <Ask
          title={plural(mine.length, "Delete {n} drawing for good?", "Delete {n} drawings for good?")}
          text={
            <>
              {fromOthers && `${t("Drawings that other people put in the trash are among them.")} `}
              {t("Their history, images and comments go away too. This cannot be undone.")}
            </>
          }
          action={t("Empty the trash")}
          danger
          onDone={async () => {
            const { deleted } = await run(api.drawings.emptyTrash())
            await refresh(...LISTS)
            say(plural(deleted, "{n} drawing deleted", "{n} drawings deleted"))
          }}
          onClose={() => setDoomed(null)}
        />
      )}
      {doomed !== null && doomed !== "all" && (
        <Ask
          title={t("Delete {title} for good?", { title: titleOf(doomed) })}
          text={t("Its history, images and comments go away too. This cannot be undone.")}
          action={t("Delete")}
          danger
          onDone={async () => {
            await run(api.drawings.destroy({ params: { id: doomed.id } }))
            await refresh(...LISTS)
            say(t("{title} is deleted", { title: titleOf(doomed) }))
          }}
          onClose={() => setDoomed(null)}
        />
      )}
    </main>
  )
}
