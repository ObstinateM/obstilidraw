import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import type { ApiKey } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { ago, capital } from "../format.ts"
import { named, quoted, rich, t } from "../i18n.ts"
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
    <Dialog title={t("Create a key")} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim() !== "") create.mutate()
        }}
      >
        <Field
          label={t("Name")}
          hint={t("What will use it, to recognize it later.")}
          value={name}
          maxLength={200}
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />
        <SelectField
          label={t("Rights")}
          value={write ? "write" : "read"}
          options={[["read", t("Read")], ["write", t("Read and write")]]}
          onPick={(v) => setWrite(v === "write")}
        />
        <SelectField
          label={t("Scope")}
          hint={t("The key acts in your name: it can never do more than you.")}
          value={collectionId}
          options={[["", t("All collections")], ...(all.data ?? []).map((c) => [c.id, named(c.name)] as const)]}
          onPick={setCollectionId}
        />
        <div className="dialog-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" kind="primary" busy={create.isPending} disabled={name.trim() === ""}>{t("Create")}</Button>
        </div>
      </form>
    </Dialog>
  )
}

const Secret = ({ secret, onClose }: { readonly secret: string; readonly onClose: () => void }) => {
  const { instance } = useMe()
  return (
    <Dialog title={t("Your new key")} onClose={onClose} width={560}>
      <div className="dialog-body">
        <p><strong>{t("Copy it now.")}</strong> {t("Obstilidraw only keeps a fingerprint of it and cannot show it again.")}</p>
        <CopyField label={t("Key")} value={secret} done={t("Key copied")} />
        <h3>{t("For an assistant that speaks MCP")}</h3>
        <pre>{snippet(instance.url, secret)}</pre>
        <div className="dialog-actions">
          <CopyButton text={snippet(instance.url, secret)} done={t("Configuration copied")} label={t("Copy the configuration")} />
          <Button onClick={onClose}>{t("Close")}</Button>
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
      <PageHead title={t("API and MCP")} actions={<Button kind="primary" icon="plus" onClick={() => setCreating(true)}>{t("Create a key")}</Button>}>
        {t("Your scripts and assistants read and change drawings, with the rights of the key.")}
      </PageHead>
      {all.data === undefined && (all.isError ? <Problem error={all.error} retry={all.refetch} /> : <Bones rows={3} />)}
      {all.data?.length === 0 && <p className="muted">{t("No keys yet.")}</p>}
      {all.data !== undefined && all.data.length > 0 && (
        <Table
          label={t("API keys")}
          columns={[[t("Key"), 26], [t("Rights"), 22], [t("Scope"), 22], [t("Last used"), 16], ["", 14]]}
          rows={all.data.map((k) => ({
            key: k.id,
            cells: [
              <span key="name">
                {k.name}
                <span className="muted small key-prefix">{k.prefix}...{several && `, ${k.owner}`}</span>
              </span>,
              k.write ? <Tag key="write" tone="warn">{t("Read and write")}</Tag> : <Tag key="read">{t("Read")}</Tag>,
              k.collectionName === null ? t("All collections") : named(k.collectionName),
              k.lastUsedAt === null ? t("Never") : capital(ago(k.lastUsedAt)),
              <Button key="revoke" kind="danger" onClick={() => setDoomed(k)}>{t("Revoke")}</Button>
            ]
          }))}
        />
      )}
      {/* Under a list of unknown length: it comes with the list, or it would be pushed down. */}
      {!all.isPending && (
        <div className="columns docs">
          <section aria-labelledby="mcp">
            <h2 id="mcp">{t("Connect an assistant")}</h2>
            <pre>{snippet(instance.url, t("YOUR_KEY"))}</pre>
            <p className="muted">{t("Tools: search, read, capture, create and change a drawing.")}</p>
          </section>
          <section aria-labelledby="api">
            <h2 id="api">{t("Call the API")}</h2>
            <pre>{ROUTES}</pre>
            <p className="muted">{rich("Every call carries the header {header}.", { header: <code>Authorization: Bearer {t("YOUR_KEY")}</code> })}</p>
            <p>
              <a href="/api/v1/docs">{t("API documentation")}</a>, <a href="/api/v1/openapi.json">{t("full OpenAPI description")}</a>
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
          title={t("Revoke {title}?", { title: quoted(doomed.name) })}
          text={
            <>
              {doomed.owner !== user.name && `${t("This key belongs to {name}.", { name: doomed.owner })} `}
              {t("Whatever uses it loses access at once, and it cannot be restored.")}
            </>
          }
          action={t("Revoke")}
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
