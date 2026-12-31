import { useQuery } from "@tanstack/react-query"
import { type ReactNode, useState } from "react"
import type { Invite, Role } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { ago, capital } from "../format.ts"
import { t } from "../i18n.ts"
import { presence, useMe } from "../queries.ts"
import { Avatar, Bones, Button, Dialog, Empty, Field, Menu, type MenuItem, Select, Tag, tip, useSay } from "../ui.tsx"
import { useChange } from "./actions.tsx"
import { Pending, useInviteLinks } from "./Invitations.tsx"
import { CopyField, PageHead, Problem, ROLES, SelectField, Table } from "./parts.tsx"

const ROLE_OPTIONS: ReadonlyArray<readonly [Role, string]> = [["member", ROLES.member], ["admin", ROLES.admin]]
const asRole = (value: string): Role => ROLE_OPTIONS.find(([role]) => role === value)?.[0] ?? "member"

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
  const [role, setRole] = useState<Role>("member")
  const create = useChange(() => run(api.people.createInvite({ payload: { email: email.trim(), role } })), ["invites"], onMade)
  return (
    <Dialog title={t("Open an account for someone")} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          create.mutate()
        }}
      >
        <p className="muted">{t("They get a workspace of their own, and see nothing of yours.")}</p>
        <Field label={t("E-mail address")} type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
        <SelectField
          label={t("Role")}
          hint={t("An admin also manages accounts, backups and the settings of the instance. Drawings of others stay out of their sight.")}
          value={role}
          options={ROLE_OPTIONS}
          onPick={(v) => setRole(asRole(v))}
        />
        <div className="dialog-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" kind="primary" busy={create.isPending}>{t("Create the link")}</Button>
        </div>
      </form>
    </Dialog>
  )
}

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
  const actions = (u: (typeof all.data)[number]): ReadonlyArray<MenuItem> => [
    ...(instance.passwords && !u.disabled
      ? [{ label: t("New password"), icon: "link" as const, onPick: () => reset.mutate({ id: u.id, name: u.name }) }]
      : []),
    u.disabled
      ? { label: t("Enable the account"), icon: "check", onPick: () => change.mutate({ id: u.id, name: u.name, disabled: false }) }
      : { label: t("Disable the account"), icon: "lock", danger: true, onPick: () => change.mutate({ id: u.id, name: u.name, disabled: true }) }
  ]
  return (
    <>
    {link !== null && <ResetLink {...link} onClose={() => setLink(null)} />}
    <Table
      label={t("Accounts")}
      columns={[[t("Person"), 34], [t("Role"), 18], [t("Drawings"), 26], [t("Last visit"), 16], ["", 6]]}
      rows={all.data.map((u) => ({
        key: u.id,
        faded: u.disabled,
        menu: u.id === me.id ? undefined : { label: t("Actions on the account of {name}", { name: u.name }), items: actions(u) },
        cells: [
          <span key="who" className="person who">
            <Avatar person={u} size={34} live={online.has(u.id)} named />
            <span className="grow">
              <span className="row">{u.name}{u.disabled && <Tag tone="neutral">{t("Disabled")}</Tag>}</span>
              <span className="muted small">{u.email}</span>
            </span>
          </span>,
          u.id === me.id ? <span key="role" {...tip(t("Only another admin can change your role"))}>{ROLES[u.role]}</span> : <Select
            key="role"
            label={t("Role of {name}", { name: u.name })}
            value={u.role}
            options={ROLE_OPTIONS}
            className="select quiet"
            disabled={change.isPending}
            onPick={(role) => change.mutate({ id: u.id, name: u.name, role: asRole(role) })}
          />,
          u.drawings,
          online.has(u.id) ? t("Online") : u.lastSeenAt === null ? t("Never") : capital(ago(u.lastSeenAt)),
          u.id !== me.id && (
            <Menu
              key="menu"
              label={t("Actions on the account of {name}", { name: u.name })}
              items={actions(u)}
            />
          )
        ]
      }))}
    />
    {children}
    </>
  )
}

export const AccountsPage = () => {
  const { user } = useMe()
  const [inviting, setInviting] = useState(false)
  const links = useInviteLinks()
  const [link, setLink] = useState<Invite | null>(null)
  if (user.role !== "admin") return <Empty title={t("This page is for admins only")} />
  return (
    <main className="main narrow">
      <PageHead title={t("Accounts")} echo actions={<Button kind="primary" icon="people" onClick={() => setInviting(true)}>{t("Invite")}</Button>}>
        {t("Everybody has a workspace of their own, and invites whoever they want to it.")}
      </PageHead>
      <People>
        <div className="accounts-foot"><Pending links={links} filter={(i) => i.workspaceId === null && i.drawingId === null} /></div>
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
