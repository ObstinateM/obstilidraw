import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { useState } from "react"
import type { DrawingSummary } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { ago, daysLeft, plural } from "../format.ts"
import { refresh, trash, useMe } from "../queries.ts"
import { Ask, Button, Empty, Bones, useSay } from "../ui.tsx"
import { LISTS, titleOf, useChange } from "./actions.tsx"
import { PageHead, Problem, Table } from "./parts.tsx"

const KEPT_DAYS = 30

export const TrashPage = () => {
  const { user } = useMe()
  const say = useSay()
  const navigate = useNavigate()
  const all = useQuery(trash)
  const [doomed, setDoomed] = useState<DrawingSummary | "all" | null>(null)
  const restore = useChange((d: DrawingSummary) => run(api.drawings.untrash({ params: { id: d.id } })), LISTS, (_, d) =>
    say(`${titleOf(d)} est de retour dans ${d.collectionName}`, {
      label: "Ouvrir",
      run: () => void navigate({ to: "/d/$id", params: { id: d.id }, search: {} })
    }))
  const rows = all.data ?? []
  const who = (d: DrawingSummary) => (d.deletedBy === null ? "" : `${d.deletedBy.id === user.id ? "Vous" : d.deletedBy.name}, `)
  const fromOthers = rows.some((d) => d.deletedBy !== null && d.deletedBy.id !== user.id)

  return (
    <main className="main narrow">
      <PageHead
        title="Corbeille"
        echo
        actions={<Button kind="danger" icon="trash" disabled={rows.length === 0} onClick={() => setDoomed("all")}>Vider la corbeille</Button>}
      >
        Un dessin supprimé reste ici {KEPT_DAYS} jours, puis disparaît avec son historique.
      </PageHead>
      {all.data === undefined && (all.isError ? <Problem error={all.error} retry={all.refetch} /> : <Bones />)}
      {all.data?.length === 0 && <Empty title="La corbeille est vide" />}
      {rows.length > 0 && (
        <Table
          label="Dessins supprimés"
          columns={[["Dessin", 26], ["Collection", 18], ["Supprimé par", 22], ["Disparaît dans", 16], ["", 18]]}
          rows={rows.map((d) => ({
            key: d.id,
            cells: [
              d.title,
              d.collectionName,
              d.deletedAt === null ? "" : `${who(d)}${ago(d.deletedAt)}`,
              d.deletedAt === null ? "" : plural(daysLeft(d.deletedAt, KEPT_DAYS), "jour"),
              <span key="actions" className="row">
                <Button
                  icon="undo"
                  busy={restore.isPending && restore.variables.id === d.id}
                  onClick={() => restore.mutate(d)}
                >
                  Restaurer
                </Button>
                <Button kind="ghost" icon="close" aria-label={`Supprimer définitivement ${titleOf(d)}`} onClick={() => setDoomed(d)} />
              </span>
            ]
          }))}
        />
      )}
      {doomed === "all" && (
        <Ask
          title={`Supprimer définitivement ${plural(rows.length, "dessin")} ?`}
          text={`${fromOthers ? "Des dessins mis à la corbeille par d'autres personnes en font partie. " : ""}Leur historique, leurs images et leurs commentaires disparaissent aussi. Il n'y a pas de retour possible.`}
          action="Vider la corbeille"
          danger
          onDone={async () => {
            const { deleted } = await run(api.drawings.emptyTrash())
            await refresh(...LISTS)
            say(plural(deleted, "dessin supprimé", "dessins supprimés"))
          }}
          onClose={() => setDoomed(null)}
        />
      )}
      {doomed !== null && doomed !== "all" && (
        <Ask
          title={`Supprimer définitivement ${titleOf(doomed)} ?`}
          text="Son historique, ses images et ses commentaires disparaissent aussi. Il n'y a pas de retour possible."
          action="Supprimer"
          danger
          onDone={async () => {
            await run(api.drawings.destroy({ params: { id: doomed.id } }))
            await refresh(...LISTS)
            say(`${titleOf(doomed)} est supprimé`)
          }}
          onClose={() => setDoomed(null)}
        />
      )}
    </main>
  )
}
