import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { useState } from "react"
import type { Collection, Member, Person } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { t } from "../i18n.ts"
import { refresh, useMe } from "../queries.ts"
import { Ask, Bones, Button, Dialog, PersonLine, Select, useSay } from "../ui.tsx"
import { useChange } from "./actions.tsx"
import { asLinkAccess, InviteForm, Pending } from "./Invitations.tsx"
import { Problem, RIGHTS } from "./parts.tsx"

const TOUCHED = ["members", "collections", "drawings", "recent", "libraries", "people"]

/** Everybody who can open the workspace of `owner`, and the way in or out. */
export const WorkspaceDialog = ({ onClose, owner }: { readonly owner: Person; readonly onClose: () => void }) => {
  const { user } = useMe()
  const say = useSay()
  const navigate = useNavigate()
  const mine = owner.id === user.id
  const params = { id: owner.id }
  const [leaving, setLeaving] = useState(false)
  const members = useQuery({ queryKey: ["members", owner.id], queryFn: () => run(api.workspaces.members({ params })) })
  const change = useChange(({ access, id }: { readonly id: string; readonly access: string }) => {
    const at = { params: { ...params, user: id } }
    return access === "" ? run(api.workspaces.removeMember(at)) : run(api.workspaces.setMember({ ...at, payload: { access: asLinkAccess(access) } }))
  }, TOUCHED)

  if (leaving) {
    return (
      <Ask
        title={t("Leave the workspace of {name}?", { name: owner.name })}
        text={t("You will no longer see its drawings, except those shared with you one by one. You will need a new invitation to come back.")}
        action={t("Leave")}
        danger
        onDone={async () => {
          await run(api.workspaces.removeMember({ params: { ...params, user: user.id } }))
          localStorage.removeItem("obstilidraw-collection")
          await refresh(...TOUCHED)
          await navigate({ to: "/", replace: true })
          say(t("You left the workspace of {name}", { name: owner.name }))
        }}
        onClose={() => setLeaving(false)}
      />
    )
  }

  const right = (m: Member) => {
    if (m.inherited) return <span className="muted small">{t("Owner")}</span>
    if (!mine) return <span className="muted small">{RIGHTS[m.access]}</span>
    return (
      <Select
        label={t("Rights of {name}", { name: m.user.name })}
        value={m.access}
        disabled={change.isPending}
        options={[["read", RIGHTS.read], ["comment", RIGHTS.comment], ["edit", RIGHTS.edit], ["", t("Remove")]]}
        onPick={(access) => change.mutate({ id: m.user.id, access })}
      />
    )
  }

  return (
    <Dialog title={mine ? t("People in my workspace") : t("Workspace of {name}", { name: owner.name })} onClose={onClose} width={560}>
      <div className="dialog-body">
        {mine && (
          <>
            <p className="muted">
              {t("They open every collection, your drafts included. To show a single drawing, use the Share button of that drawing.")}
            </p>
            <InviteForm
              send={(payload) => run(api.workspaces.invite({ params, payload }))}
              keys={TOUCHED}
              onAdded={() => say(t("Added to your workspace"))}
            />
          </>
        )}
        {members.isPending && <Bones rows={2} faces />}
        {members.isError && <Problem error={members.error} retry={members.refetch} />}
        {members.data !== undefined && (
          <ul className="list">
            {members.data.map((m) => (
              <li key={m.user.id}>
                <PersonLine person={m.user.id === user.id ? { ...m.user, name: t("{name} (you)", { name: m.user.name }) } : m.user} under={m.email} />
                {right(m)}
              </li>
            ))}
          </ul>
        )}
        {mine && <Pending filter={(i) => i.workspaceId === user.id} />}
        <div className="dialog-actions">
          {!mine && <Button kind="danger" icon="out" onClick={() => setLeaving(true)}>{t("Leave the workspace")}</Button>}
          <Button onClick={onClose}>{t("Close")}</Button>
        </div>
      </div>
    </Dialog>
  )
}

export const NewCollection = ({ onClose, onMade, owner }: {
  readonly owner: Person
  readonly onClose: () => void
  readonly onMade: (made: Collection) => void
}) => (
  <Ask
    title={t("New collection")}
    field={t("Name")}
    action={t("Create")}
    onDone={async (name) => {
      const made = await run(api.collections.create({ payload: { name, workspaceId: owner.id } }))
      await refresh("collections")
      onMade(made)
    }}
    onClose={onClose}
  />
)
