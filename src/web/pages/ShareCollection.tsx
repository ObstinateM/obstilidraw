import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { allows, type Collection, type Member } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { quoted, t } from "../i18n.ts"
import { people, useMe } from "../queries.ts"
import { Bones, Button, Dialog, Field, PersonLine, Select } from "../ui.tsx"
import { useChange } from "./actions.tsx"
import { Problem, RIGHTS, SelectField } from "./parts.tsx"

const TEAM = [
  ["edit", t("The whole team can edit")],
  ["read", t("The whole team can view")],
  ["", t("Only the people you choose")]
] as const
export const TeamAccess = ({ value, onPick, disabled = false }: {
  readonly value: Collection["teamAccess"]
  readonly onPick: (value: Collection["teamAccess"]) => void
  readonly disabled?: boolean
}) => (
  <SelectField
    label={t("Who has access")}
    value={value ?? ""}
    disabled={disabled}
    options={TEAM}
    onPick={(v) => onPick(v === "edit" || v === "read" ? v : null)}
  />
)

type Grant = "read" | "edit" | "manage"
const GRANTS: ReadonlyArray<readonly [Grant, string]> = [["read", RIGHTS.read], ["edit", RIGHTS.edit], ["manage", RIGHTS.manage]]
const asGrant = (value: string): Grant => (value === "edit" || value === "manage" ? value : "read")

export const ShareCollection = ({ collection, onClose }: { readonly collection: Collection; readonly onClose: () => void }) => {
  const { user } = useMe()
  const manages = allows(collection.access, "manage")
  const id = collection.id
  const members = useQuery({ queryKey: ["members", id], queryFn: () => run(api.collections.members({ params: { id } })) })
  const everybody = useQuery(people)
  const [added, setAdded] = useState("")
  const [grant, setGrant] = useState<Grant>("edit")
  const touched = ["members", "collections", "drawings"]

  const team = useChange((teamAccess: Collection["teamAccess"]) => run(api.collections.update({ params: { id }, payload: { teamAccess } })), touched)
  const set = useChange((m: { readonly user: string; readonly access: Grant }) =>
    run(api.collections.setMember({ params: { id, user: m.user }, payload: { access: m.access } })), touched)
  const remove = useChange((member: string) => run(api.collections.removeMember({ params: { id, user: member } })), touched)
  const busy = team.isPending || set.isPending || remove.isPending

  const chosen = new Set((members.data ?? []).filter((m) => !m.inherited || m.access === "manage").map((m) => m.user.id))
  const others = (everybody.data ?? []).filter((p) => !chosen.has(p.id))

  const right = (m: Member) => {
    if (m.inherited) return <span className="muted small">{m.access === "manage" ? "Admin" : t("{right}, through the team", { right: RIGHTS[m.access] })}</span>
    if (!manages) return <span className="muted small">{RIGHTS[m.access]}</span>
    return (
      <Select
        label={t("Rights of {name}", { name: m.user.name })}
        value={m.access}
        disabled={busy}
        options={[...GRANTS, ["", t("Remove")]]}
        onPick={(v) => v === "" ? remove.mutate(m.user.id) : set.mutate({ user: m.user.id, access: asGrant(v) })}
      />
    )
  }

  return (
    <Dialog title={t("Share {title}", { title: quoted(collection.name) })} onClose={onClose} width={520}>
      <div className="dialog-body">
        <TeamAccess value={collection.teamAccess} disabled={!manages || busy} onPick={(v) => team.mutate(v)} />
        {manages && others.length > 0 && (
          <form
            className="add-person"
            onSubmit={(e) => {
              e.preventDefault()
              if (added !== "") set.mutate({ user: added, access: grant }, { onSuccess: () => setAdded("") })
            }}
          >
            <Select
              label={t("Add someone")}
              value={added}
              options={[["", t("Add someone")], ...others.map((p) => [p.id, p.id === user.id ? t("{name} (you)", { name: p.name }) : p.name] as const)]}
              onPick={setAdded}
            />
            <Select label={t("Their rights")} value={grant} options={GRANTS} onPick={(v) => setGrant(asGrant(v))} />
            <Button type="submit" kind="primary" busy={set.isPending} disabled={added === ""}>{t("Add")}</Button>
          </form>
        )}
        {members.isPending && <Bones rows={3} faces />}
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
        <p className="muted small">
          {t("Somebody whose role is Reader can only view and comment, even with the right to edit here.")}
        </p>
      </div>
    </Dialog>
  )
}

export const NewCollection = ({ onClose, onMade }: { readonly onClose: () => void; readonly onMade: (made: Collection) => void }) => {
  const [name, setName] = useState("")
  const [teamAccess, setTeamAccess] = useState<Collection["teamAccess"]>("edit")
  const create = useChange(() => run(api.collections.create({ payload: { name: name.trim(), teamAccess } })), ["collections"], (made) => {
    onClose()
    onMade(made)
  })
  return (
    <Dialog title={t("New collection")} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim() !== "") create.mutate()
        }}
      >
        <Field label={t("Name")} value={name} maxLength={200} autoFocus onChange={(e) => setName(e.target.value)} />
        <TeamAccess value={teamAccess} onPick={setTeamAccess} />
        <div className="dialog-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" kind="primary" busy={create.isPending} disabled={name.trim() === ""}>{t("Create")}</Button>
        </div>
      </form>
    </Dialog>
  )
}
