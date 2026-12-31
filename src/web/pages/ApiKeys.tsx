import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import type { ApiKey } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { ago, capital } from "../format.ts"
import { collections, refresh, useMe } from "../queries.ts"
import { Ask, Bones, Button, Dialog, Field, Tag } from "../ui.tsx"
import { useChange } from "./actions.tsx"
import { CopyButton, CopyField, PageHead, Problem, SelectField, Table } from "./parts.tsx"
import { SettingsFrame } from "./SettingsFrame.tsx"

const snippet = (url: string, secret: string) =>
  JSON.stringify({ mcpServers: { obstilidraw: { type: "http", url: `${url}/mcp`, headers: { Authorization: `Bearer ${secret}` } } } }, null, 2)

const ROUTES = `GET    /api/v1/drawings
POST   /api/v1/drawings
GET    /api/v1/drawings/:id
PATCH  /api/v1/drawings/:id/elements
GET    /api/v1/drawings/:id/export.png
GET    /api/v1/search?q=`

const NewKey = ({ onClose, onMade }: { readonly onClose: () => void; readonly onMade: (secret: string) => void }) => {
  const [name, setName] = useState("")
  const [write, setWrite] = useState(false)
  const [collectionId, setCollectionId] = useState("")
  const all = useQuery(collections)
  const create = useChange(
    () => run(api.keys.create({ payload: { name: name.trim(), write, collectionId: collectionId === "" ? null : collectionId } })),
    ["keys"],
    ({ secret }) => onMade(secret)
  )
  return (
    <Dialog title="Créer une clé" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim() !== "") create.mutate()
        }}
      >
        <Field
          label="Nom"
          hint="Ce qui s'en servira, pour la reconnaître plus tard."
          value={name}
          maxLength={200}
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />
        <SelectField
          label="Droits"
          value={write ? "write" : "read"}
          options={[["read", "Lecture"], ["write", "Lecture et écriture"]]}
          onPick={(v) => setWrite(v === "write")}
        />
        <SelectField
          label="Portée"
          hint="La clé agit en votre nom : elle ne peut jamais faire plus que vous."
          value={collectionId}
          options={[["", "Toutes les collections"], ...(all.data ?? []).map((c) => [c.id, c.name] as const)]}
          onPick={setCollectionId}
        />
        <div className="dialog-actions">
          <Button onClick={onClose}>Annuler</Button>
          <Button type="submit" kind="primary" busy={create.isPending} disabled={name.trim() === ""}>Créer</Button>
        </div>
      </form>
    </Dialog>
  )
}

const Secret = ({ secret, onClose }: { readonly secret: string; readonly onClose: () => void }) => {
  const { instance } = useMe()
  return (
    <Dialog title="Votre nouvelle clé" onClose={onClose} width={560}>
      <div className="dialog-body">
        <p><strong>Copiez-la maintenant.</strong> Obstilidraw n'en garde qu'une empreinte et ne pourra plus vous la montrer.</p>
        <CopyField label="Clé" value={secret} done="Clé copiée" />
        <h3>Pour un assistant compatible MCP</h3>
        <pre>{snippet(instance.url, secret)}</pre>
        <div className="dialog-actions">
          <CopyButton text={snippet(instance.url, secret)} done="Configuration copiée" label="Copier la configuration" />
          <Button onClick={onClose}>Fermer</Button>
        </div>
      </div>
    </Dialog>
  )
}

export const ApiKeysPage = () => {
  const { instance, user } = useMe()
  const all = useQuery({ queryKey: ["keys"], queryFn: () => run(api.keys.list()) })
  const [creating, setCreating] = useState(false)
  const [secret, setSecret] = useState<string | null>(null)
  const [doomed, setDoomed] = useState<ApiKey | null>(null)
  const several = new Set((all.data ?? []).map((k) => k.owner)).size > 1
  return (
    <SettingsFrame>
      <PageHead title="API et MCP" actions={<Button kind="primary" icon="plus" onClick={() => setCreating(true)}>Créer une clé</Button>}>
        Vos scripts et vos assistants lisent et modifient les dessins, avec les droits de la clé.
      </PageHead>
      {all.data === undefined && (all.isError ? <Problem error={all.error} retry={all.refetch} /> : <Bones rows={3} />)}
      {all.data?.length === 0 && <p className="muted">Aucune clé pour l'instant.</p>}
      {all.data !== undefined && all.data.length > 0 && (
        <Table
          label="Clés d'API"
          columns={[["Clé", 26], ["Droits", 22], ["Portée", 22], ["Dernier usage", 16], ["", 14]]}
          rows={all.data.map((k) => ({
            key: k.id,
            cells: [
              <span key="name">
                {k.name}
                <span className="muted small key-prefix">{k.prefix}...{several && `, ${k.owner}`}</span>
              </span>,
              k.write ? <Tag key="write" tone="warn">Lecture et écriture</Tag> : <Tag key="read">Lecture</Tag>,
              k.collectionName ?? "Toutes les collections",
              k.lastUsedAt === null ? "Jamais" : capital(ago(k.lastUsedAt)),
              <Button key="revoke" kind="danger" onClick={() => setDoomed(k)}>Révoquer</Button>
            ]
          }))}
        />
      )}
      {/* Under a list of unknown length: it comes with the list, or it would be pushed down. */}
      {!all.isPending && (
        <div className="columns docs">
          <section aria-labelledby="mcp">
            <h2 id="mcp">Brancher un assistant</h2>
            <pre>{snippet(instance.url, "VOTRE_CLÉ")}</pre>
            <p className="muted">Outils : chercher, lire, capturer, créer, modifier un dessin.</p>
          </section>
          <section aria-labelledby="api">
            <h2 id="api">Appeler l'API</h2>
            <pre>{ROUTES}</pre>
            <p className="muted">Chaque appel porte l'en-tête <code>Authorization: Bearer VOTRE_CLÉ</code>.</p>
            <p>
              <a href="/api/v1/docs">Documentation de l'API</a>, <a href="/api/v1/openapi.json">description OpenAPI complète</a>
            </p>
          </section>
        </div>
      )}
      {creating && (
        <NewKey
          onClose={() => setCreating(false)}
          onMade={(made) => {
            setCreating(false)
            setSecret(made)
          }}
        />
      )}
      {secret !== null && <Secret secret={secret} onClose={() => setSecret(null)} />}
      {doomed !== null && (
        <Ask
          title={`Révoquer « ${doomed.name} » ?`}
          text={`${doomed.owner === user.name ? "" : `Cette clé appartient à ${doomed.owner}. `}Ce qui l'utilise perd l'accès tout de suite, et elle ne peut pas être rétablie.`}
          action="Révoquer"
          danger
          onDone={async () => {
            await run(api.keys.revoke({ params: { id: doomed.id } }))
            await refresh("keys")
          }}
          onClose={() => setDoomed(null)}
        />
      )}
    </SettingsFrame>
  )
}
