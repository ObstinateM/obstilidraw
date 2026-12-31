import { useQuery } from "@tanstack/react-query"
import { type ReactNode, useState } from "react"
import type { Invite, Role } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { ago, capital } from "../format.ts"
import { named, plural, rich, t } from "../i18n.ts"
import { collections, presence, useMe } from "../queries.ts"
import { Avatar, Bones, Button, Dialog, Empty, Field, Menu, Select, Tag, useSay } from "../ui.tsx"
import { useChange } from "./actions.tsx"
import { CopyField, PageHead, Problem, ROLES, SelectField, Table } from "./parts.tsx"

const ROLE_OPTIONS: ReadonlyArray<readonly [Role, string]> = [["admin", ROLES.admin], ["edit", ROLES.edit], ["read", ROLES.read]]
const asRole = (value: string): Role => ROLE_OPTIONS.find(([role]) => role === value)?.[0] ?? "read"

const InviteLink = ({ invite, onClose }: { readonly invite: Invite; readonly onClose: () => void }) => (
  <Dialog title={t("Invitation for {email}", { email: invite.email })} onClose={onClose} width={520}>
    <div className="dialog-body">
      <p>
        <strong>{t("Obstilidraw does not send e-mail.")}</strong>{" "}
        {t("Copy this link and send it yourself: it is valid for 7 days and works once.")}
      </p>
      <CopyField label={t("Invitation link")} value={invite.url ?? ""} done={t("Link copied")} />
      <p className="muted small">{t("This link will not be shown again. If you lose it, “New link” makes another one.")}</p>
      <div className="dialog-actions"><Button onClick={onClose}>{t("Close")}</Button></div>
    </div>
  </Dialog>
)

const ResetLink = ({ name, onClose, url }: { readonly name: string; readonly onClose: () => void; readonly url: string }) => (
  <Dialog title={t("New password for {name}", { name })} onClose={onClose} width={520}>
    <div className="dialog-body">
      <p>{t("Send this link yourself: it lets them choose a new password within 24 hours, once. The old one still works until then.")}</p>
      <CopyField label={t("Link")} value={url} done={t("Link copied")} />
      <div className="dialog-actions"><Button onClick={onClose}>{t("Close")}</Button></div>
    </div>
  </Dialog>
)

const NewInvite = ({ onClose, onMade }: { readonly onClose: () => void; readonly onMade: (invite: Invite) => void }) => {
  const [email, setEmail] = useState("")
  const [role, setRole] = useState<Role>("edit")
  const [collectionId, setCollectionId] = useState("")
  const all = useQuery(collections)
  const create = useChange(
    () => run(api.people.createInvite({ payload: { email: email.trim(), role, collectionId: collectionId === "" ? undefined : collectionId } })),
    ["invites"],
    onMade
  )
  return (
    <Dialog title={t("Invite someone")} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          create.mutate()
        }}
      >
        <Field label={t("E-mail address")} type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
        <SelectField label={t("Role")} value={role} options={ROLE_OPTIONS} onPick={(v) => setRole(asRole(v))} />
        <SelectField
          label={t("Collection to open to them")}
          hint={t("They can open the collections of the whole team in any case.")}
          value={collectionId}
          options={[["", t("None in particular")], ...(all.data ?? []).filter((c) => !c.personal).map((c) => [c.id, c.name] as const)]}
          onPick={setCollectionId}
        />
        <div className="dialog-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" kind="primary" busy={create.isPending}>{t("Create the link")}</Button>
        </div>
      </form>
    </Dialog>
  )
}

const expiry = (invite: Invite): string => {
  const hours = (invite.expiresAt.getTime() - Date.now()) / 3_600_000
  if (hours <= 0) return t("link expired")
  return hours < 24 ? t("expires in less than a day") : plural(Math.round(hours / 24), "expires in {n} day", "expires in {n} days")
}

const Pending = ({ onLink }: { readonly onLink: (invite: Invite) => void }) => {
  const all = useQuery({ queryKey: ["invites"], queryFn: () => run(api.people.invites()) })
  const renew = useChange((id: string) => run(api.people.renewInvite({ params: { id } })), ["invites"], onLink)
  const cancel = useChange((id: string) => run(api.people.cancelInvite({ params: { id } })), ["invites"])
  return (
    <section className="pending" aria-labelledby="pending">
      <h2 id="pending">{t("Pending invitations")}</h2>
      {all.data === undefined && (all.isError ? <Problem error={all.error} retry={all.refetch} /> : <Bones faces />)}
      {all.data?.length === 0 && <p className="muted">{t("No pending invitations.")}</p>}
      <ul className="list">
        {all.data?.map((i) => (
          <li key={i.id}>
            <div className="grow">
              <strong className="clip">{i.email}</strong>
              <div className="muted small">
                {i.target === null
                  ? t("{role}, {expiry}", { role: ROLES[i.role], expiry: expiry(i) })
                  : t("{role}, access to {target}, {expiry}", { role: ROLES[i.role], target: named(i.target), expiry: expiry(i) })}
              </div>
            </div>
            <Button busy={renew.isPending && renew.variables === i.id} onClick={() => renew.mutate(i.id)}>{t("New link")}</Button>
            <Button kind="danger" busy={cancel.isPending && cancel.variables === i.id} onClick={() => cancel.mutate(i.id)}>{t("Cancel")}</Button>
          </li>
        ))}
      </ul>
    </section>
  )
}

const Roles = () => (
  <section className="box roles">
    <h2>{t("What each role can do")}</h2>
    <p>{rich("{role}: view, comment, follow a presentation.", { role: <strong>{ROLES.read}</strong> })}</p>
    <p>{rich("{role}: draw, share, restore a version.", { role: <strong>{ROLES.edit}</strong> })}</p>
    <p>
      {rich("{role}: manage people, keys, backups and every collection of the team. The drafts of others stay private.", {
        role: <strong>{ROLES.admin}</strong>
      })}
    </p>
  </section>
)

/** `children`: under a table of unknown length, they come with it. */
const People = ({ children }: { readonly children: ReactNode }) => {
  const { instance, user: me } = useMe()
  const say = useSay()
  const [link, setLink] = useState<{ readonly name: string; readonly url: string } | null>(null)
  const reset = useChange(
    ({ id }: { readonly id: string; readonly name: string }) => run(api.people.resetPassword({ params: { id } })),
    [],
    ({ url }, { name }) => setLink({ name, url })
  )
  const online = new Set((useQuery(presence).data ?? []).map((p) => p.id))
  const all = useQuery({ queryKey: ["users"], queryFn: () => run(api.people.users()) })
  const change = useChange(
    ({ id, ...payload }: { readonly id: string; readonly name: string; readonly role?: Role; readonly disabled?: boolean }) =>
      run(api.people.updateUser({ params: { id }, payload: { role: payload.role, disabled: payload.disabled } })),
    ["users", "people", "collections"],
    (_, { disabled, name, role }) =>
      say(role !== undefined
        ? t("{name}: role {role}", { name, role: ROLES[role] })
        : disabled === true ? t("The account of {name} is disabled", { name }) : t("The account of {name} is enabled again", { name }))
  )
  if (all.data === undefined) return all.isError ? <Problem error={all.error} retry={all.refetch} /> : <Bones faces />
  return (
    <>
    {link !== null && <ResetLink {...link} onClose={() => setLink(null)} />}
    <Table
      label={t("People in the team")}
      columns={[[t("Person"), 34], [t("Role"), 18], ["Collections", 26], [t("Last visit"), 16], ["", 6]]}
      rows={all.data.map((u) => ({
        key: u.id,
        faded: u.disabled,
        cells: [
          <span key="who" className="person who">
            <Avatar person={u} size={34} live={online.has(u.id)} named />
            <span className="grow">
              <span className="row">{u.name}{u.disabled && <Tag tone="neutral">{t("Disabled")}</Tag>}</span>
              <span className="muted small">{u.email}</span>
            </span>
          </span>,
          <Select
            key="role"
            label={t("Role of {name}", { name: u.name })}
            value={u.role}
            options={ROLE_OPTIONS}
            disabled={u.id === me.id || change.isPending}
            title={u.id === me.id ? t("Only another admin can change your role") : undefined}
            onPick={(role) => change.mutate({ id: u.id, name: u.name, role: asRole(role) })}
          />,
          u.role === "admin" ? t("All") : u.collections.length === 0 ? t("None") : u.collections.map(named).join(", "),
          online.has(u.id) ? t("Online") : u.lastSeenAt === null ? t("Never") : capital(ago(u.lastSeenAt)),
          u.id !== me.id && (
            <Menu
              key="menu"
              label={t("Actions on the account of {name}", { name: u.name })}
              items={[
                ...(instance.passwords && !u.disabled
                  ? [{ label: t("New password"), icon: "link" as const, onPick: () => reset.mutate({ id: u.id, name: u.name }) }]
                  : []),
                u.disabled
                  ? { label: t("Enable the account"), icon: "check", onPick: () => change.mutate({ id: u.id, name: u.name, disabled: false }) }
                  : { label: t("Disable the account"), icon: "lock", danger: true, onPick: () => change.mutate({ id: u.id, name: u.name, disabled: true }) }
              ]}
            />
          )
        ]
      }))}
    />
    {children}
    </>
  )
}

export const TeamPage = () => {
  const { user } = useMe()
  const [inviting, setInviting] = useState(false)
  const [link, setLink] = useState<Invite | null>(null)
  if (user.role !== "admin") return <Empty title={t("This page is for admins only")} />
  return (
    <main className="main narrow">
      <PageHead title={t("Team")} echo actions={<Button kind="primary" icon="plus" onClick={() => setInviting(true)}>{t("Invite")}</Button>}>
        {t("The role applies to the whole instance. Each collection can then open or restrict its own access.")}
      </PageHead>
      <People>
        <div className="columns team-foot">
          <Pending onLink={setLink} />
          <Roles />
        </div>
      </People>
      {inviting && (
        <NewInvite
          onClose={() => setInviting(false)}
          onMade={(made) => {
            setInviting(false)
            setLink(made)
          }}
        />
      )}
      {link !== null && <InviteLink invite={link} onClose={() => setLink(null)} />}
    </main>
  )
}
