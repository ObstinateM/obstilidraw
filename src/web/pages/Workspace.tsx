import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { useState } from "react"
import { type Access, allows, type Collection, type Member, type Workspace } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { quoted, t } from "../i18n.ts"
import { client, collections, refresh, useMe } from "../queries.ts"
import { Ask, Bones, Dialog, Menu, type MenuItem, PersonLine, Select, useSay } from "../ui.tsx"
import { useChange } from "./actions.tsx"
import { InviteForm, Pending, useInviteLinks } from "./Invitations.tsx"
import { Problem, RIGHTS } from "./parts.tsx"

const TOUCHED = ["members", "workspaces", "collections", "drawings", "recent", "libraries", "people"]
const LEVELS: ReadonlyArray<Access> = ["read", "comment", "edit", "manage"]

/** Everybody who can open a workspace, and the way in or out. */
type Step = "people" | "leave" | "rename" | "remove"

/** `start`: straight to one of its questions, for a menu elsewhere. */
export const WorkspaceDialog = ({ onClose, start = "people", workspace }: {
  readonly workspace: Pick<Workspace, "id" | "name" | "personal" | "access">
  readonly start?: Step
  readonly onClose: () => void
}) => {
  const { user } = useMe()
  const say = useSay()
  const navigate = useNavigate()
  const { id, name, personal } = workspace
  const manages = allows(workspace.access, "manage")
  const links = useInviteLinks()
  const params = { id }
  const [step, setStep] = useState<Step>(start)
  const members = useQuery({ queryKey: ["members", id], queryFn: () => run(api.workspaces.members({ params })) })
  const change = useChange(({ access, person }: { readonly person: string; readonly access: string }) => {
    const at = { params: { ...params, user: person } }
    const level = LEVELS.find((l) => l === access)
    return level === undefined ? run(api.workspaces.removeMember(at)) : run(api.workspaces.setMember({ ...at, payload: { access: level } }))
  }, TOUCHED)
  const back = () => (start === "people" ? setStep("people") : onClose())
  const gone = async (words: string) => {
    localStorage.removeItem("obstilidraw-collection")
    await navigate({ to: "/", replace: true })
    await refresh(...TOUCHED)
    say(words)
  }

  if (step === "leave") {
    return (
      <Ask
        title={personal ? t("Leave the workspace of {name}?", { name }) : t("Leave {title}?", { title: quoted(name) })}
        text={t("You will no longer see its drawings, except those shared with you one by one. You will need a new invitation to come back.")}
        action={t("Leave")}
        danger
        onDone={async () => {
          await run(api.workspaces.removeMember({ params: { ...params, user: user.id } }))
          await gone(personal ? t("You left the workspace of {name}", { name }) : t("You left {title}", { title: quoted(name) }))
        }}
        onClose={back}
      />
    )
  }
  if (step === "rename") {
    return (
      <Ask
        title={t("Rename the workspace")}
        field={t("Name")}
        initial={name}
        action={t("Rename")}
        onDone={async (next) => {
          await run(api.workspaces.rename({ params, payload: { name: next } }))
          await refresh("workspaces", "collections", "drawings", "recent", "libraries")
        }}
        onClose={back}
      />
    )
  }
  if (step === "remove") {
    return (
      <Ask
        title={t("Delete {title}?", { title: quoted(name) })}
        text={t("Only a workspace without drawings can be deleted. Its empty collections go with it, for everybody.")}
        action={t("Delete")}
        danger
        onDone={async () => {
          await run(api.workspaces.remove({ params }))
          await gone(t("{title} is deleted", { title: quoted(name) }))
        }}
        onClose={back}
      />
    )
  }

  const right = (m: Member) => {
    if (m.inherited) return <span className="muted small right">{t("Owner")}</span>
    // Nobody lowers their own rights here: leaving is what they want.
    if (!manages || m.user.id === user.id) return <span className="muted small right">{RIGHTS[m.access]}</span>
    return (
      <Select
        label={t("Rights of {name}", { name: m.user.name })}
        className="select quiet"
        value={m.access}
        disabled={change.isPending}
        options={[
          ...LEVELS.filter((l) => !personal || l !== "manage").map((l) => [l, RIGHTS[l]] as const),
          ["", t("Remove")]
        ]}
        onPick={(access) => change.mutate({ person: m.user.id, access })}
      />
    )
  }

  // Somebody has to stay in charge.
  const alone = manages && !(members.data ?? []).some((m) => m.user.id !== user.id && m.access === "manage")
  const items: ReadonlyArray<MenuItem> = [
    ...(manages && !personal ? [{ label: t("Rename"), icon: "pen", onPick: () => setStep("rename") } as const] : []),
    ...(alone ? [] : [{ label: t("Leave the workspace"), icon: "out", danger: true, onPick: () => setStep("leave") } as const]),
    ...(manages && !personal ? [{ label: t("Delete"), icon: "trash", danger: true, onPick: () => setStep("remove") } as const] : [])
  ]

  return (
    <Dialog
      title={id === user.id ? t("My workspace") : personal ? t("Workspace of {name}", { name }) : name}
      actions={items.length > 0 && <Menu label={t("Actions on the workspace {name}", { name })} items={items} />}
      onClose={onClose}
    >
      <div className="dialog-body">
        {manages && (
          <div className="stack tight">
            <InviteForm
              send={(payload) => run(api.workspaces.invite({ params, payload }))}
              keys={TOUCHED}
              links={links}
              onAdded={() => say(t("Added to the workspace"))}
            />
            {personal && <p className="muted small">{t("People you invite see everything here, your drafts included.")}</p>}
          </div>
        )}
        {members.isPending && <Bones rows={2} faces />}
        {members.isError && <Problem error={members.error} retry={members.refetch} />}
        {members.data !== undefined && (
          <ul className="list">
            {members.data.map((m) => (
              <li key={m.user.id}>
                {m.user.id === user.id
                  ? <PersonLine person={{ ...m.user, name: t("{name} (you)", { name: m.user.name }) }} />
                  : <PersonLine person={m.user} under={m.email} />}
                {right(m)}
              </li>
            ))}
          </ul>
        )}
        {manages && <Pending links={links} filter={(i) => i.workspaceId === id} />}
      </div>
    </Dialog>
  )
}

/** A place for several people, apart from the workspace each of them has. */
export const NewWorkspace = ({ onClose, onMade }: { readonly onClose: () => void; readonly onMade: (id: string) => void }) => {
  const navigate = useNavigate()
  return (
    <Ask
      title={t("New workspace")}
      text={t("A place to draw with other people: a company, a client, a club. Your own workspace stays apart.")}
      field={t("Name")}
      action={t("Create")}
      onDone={async (name) => {
        const made = await run(api.workspaces.create({ payload: { name } }))
        await refresh("workspaces", "collections")
        const first = client.getQueryData(collections.queryKey)?.find((c) => c.workspace.id === made.id)
        if (first !== undefined) await navigate({ to: "/c/$id", params: { id: first.id } })
        onMade(made.id)
      }}
      onClose={onClose}
    />
  )
}

export const NewCollection = ({ onClose, onMade, workspace }: {
  readonly workspace: Pick<Workspace, "id">
  readonly onClose: () => void
  readonly onMade: (made: Collection) => void
}) => (
  <Ask
    title={t("New collection")}
    field={t("Name")}
    action={t("Create")}
    onDone={async (name) => {
      const made = await run(api.collections.create({ payload: { name, workspaceId: workspace.id } }))
      await refresh("collections")
      onMade(made)
    }}
    onClose={onClose}
  />
)
