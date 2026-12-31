import { useQuery } from "@tanstack/react-query"
import { type ReactNode, useState } from "react"
import type { Invite, Role } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { ago, capital, plural } from "../format.ts"
import { collections, presence, useMe } from "../queries.ts"
import { Avatar, Bones, Button, Dialog, Empty, Field, Menu, Select, Tag, useSay } from "../ui.tsx"
import { useChange } from "./actions.tsx"
import { CopyField, PageHead, Problem, ROLES, SelectField, Table } from "./parts.tsx"

const ROLE_OPTIONS: ReadonlyArray<readonly [Role, string]> = [["admin", ROLES.admin], ["edit", ROLES.edit], ["read", ROLES.read]]
const asRole = (value: string): Role => ROLE_OPTIONS.find(([role]) => role === value)?.[0] ?? "read"

const InviteLink = ({ invite, onClose }: { readonly invite: Invite; readonly onClose: () => void }) => (
  <Dialog title={`Invitation pour ${invite.email}`} onClose={onClose} width={520}>
    <div className="dialog-body">
      <p>
        <strong>Obstilidraw n'envoie pas d'e-mail.</strong> Copiez ce lien et transmettez-le vous-même : il est valable 7 jours et sert une seule fois.
      </p>
      <CopyField label="Lien d'invitation" value={invite.url ?? ""} done="Lien copié" />
      <p className="muted small">Ce lien ne sera plus affiché ensuite. Si vous le perdez, « Nouveau lien » en crée un autre.</p>
      <div className="dialog-actions"><Button onClick={onClose}>Fermer</Button></div>
    </div>
  </Dialog>
)

const ResetLink = ({ name, onClose, url }: { readonly name: string; readonly onClose: () => void; readonly url: string }) => (
  <Dialog title={`Nouveau mot de passe pour ${name}`} onClose={onClose} width={520}>
    <div className="dialog-body">
      <p>Transmettez ce lien vous-même : il permet de choisir un nouveau mot de passe pendant 24 heures, une seule fois. L'ancien marche encore d'ici là.</p>
      <CopyField label="Lien" value={url} done="Lien copié" />
      <div className="dialog-actions"><Button onClick={onClose}>Fermer</Button></div>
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
    <Dialog title="Inviter une personne" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          create.mutate()
        }}
      >
        <Field label="Adresse e-mail" type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
        <SelectField label="Rôle" value={role} options={ROLE_OPTIONS} onPick={(v) => setRole(asRole(v))} />
        <SelectField
          label="Collection à lui ouvrir"
          hint="Les collections ouvertes à toute l'équipe lui seront accessibles dans tous les cas."
          value={collectionId}
          options={[["", "Aucune en particulier"], ...(all.data ?? []).filter((c) => !c.personal).map((c) => [c.id, c.name] as const)]}
          onPick={setCollectionId}
        />
        <div className="dialog-actions">
          <Button onClick={onClose}>Annuler</Button>
          <Button type="submit" kind="primary" busy={create.isPending}>Créer le lien</Button>
        </div>
      </form>
    </Dialog>
  )
}

const expiry = (invite: Invite): string => {
  const hours = (invite.expiresAt.getTime() - Date.now()) / 3_600_000
  if (hours <= 0) return "lien expiré"
  return hours < 24 ? "expire dans moins d'un jour" : `expire dans ${plural(Math.round(hours / 24), "jour")}`
}

const Pending = ({ onLink }: { readonly onLink: (invite: Invite) => void }) => {
  const all = useQuery({ queryKey: ["invites"], queryFn: () => run(api.people.invites()) })
  const renew = useChange((id: string) => run(api.people.renewInvite({ params: { id } })), ["invites"], onLink)
  const cancel = useChange((id: string) => run(api.people.cancelInvite({ params: { id } })), ["invites"])
  return (
    <section className="pending" aria-labelledby="pending">
      <h2 id="pending">Invitations en attente</h2>
      {all.data === undefined && (all.isError ? <Problem error={all.error} retry={all.refetch} /> : <Bones faces />)}
      {all.data?.length === 0 && <p className="muted">Aucune invitation en attente.</p>}
      <ul className="list">
        {all.data?.map((i) => (
          <li key={i.id}>
            <div className="grow">
              <strong className="clip">{i.email}</strong>
              <div className="muted small">
                {ROLES[i.role]}{i.target === null ? "" : `, accès à ${i.target}`}, {expiry(i)}
              </div>
            </div>
            <Button busy={renew.isPending && renew.variables === i.id} onClick={() => renew.mutate(i.id)}>Nouveau lien</Button>
            <Button kind="danger" busy={cancel.isPending && cancel.variables === i.id} onClick={() => cancel.mutate(i.id)}>Annuler</Button>
          </li>
        ))}
      </ul>
    </section>
  )
}

const Roles = () => (
  <section className="box roles">
    <h2>Ce que permet chaque rôle</h2>
    <p><strong>Lecture</strong> : voir, commenter, suivre une présentation.</p>
    <p><strong>Édition</strong> : dessiner, partager, restaurer une version.</p>
    <p><strong>Admin</strong> : gérer les personnes, les clés, les sauvegardes et toutes les collections de l'équipe. Les brouillons des autres restent privés.</p>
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
      say(role !== undefined ? `${name} : rôle ${ROLES[role]}` : disabled === true ? `Le compte de ${name} est désactivé` : `Le compte de ${name} est réactivé`)
  )
  if (all.data === undefined) return all.isError ? <Problem error={all.error} retry={all.refetch} /> : <Bones faces />
  return (
    <>
    {link !== null && <ResetLink {...link} onClose={() => setLink(null)} />}
    <Table
      label="Personnes de l'équipe"
      columns={[["Personne", 34], ["Rôle", 18], ["Collections", 26], ["Dernière visite", 16], ["", 6]]}
      rows={all.data.map((u) => ({
        key: u.id,
        faded: u.disabled,
        cells: [
          <span key="who" className="person who">
            <Avatar person={u} size={34} live={online.has(u.id)} named />
            <span className="grow">
              <span className="row">{u.name}{u.disabled && <Tag tone="neutral">Désactivé</Tag>}</span>
              <span className="muted small">{u.email}</span>
            </span>
          </span>,
          <Select
            key="role"
            label={`Rôle de ${u.name}`}
            value={u.role}
            options={ROLE_OPTIONS}
            disabled={u.id === me.id || change.isPending}
            title={u.id === me.id ? "Seul un autre admin peut changer votre rôle" : undefined}
            onPick={(role) => change.mutate({ id: u.id, name: u.name, role: asRole(role) })}
          />,
          u.role === "admin" ? "Toutes" : u.collections.length === 0 ? "Aucune" : u.collections.join(", "),
          online.has(u.id) ? "En ligne" : u.lastSeenAt === null ? "Jamais" : capital(ago(u.lastSeenAt)),
          u.id !== me.id && (
            <Menu
              key="menu"
              label={`Actions sur le compte de ${u.name}`}
              items={[
                ...(instance.passwords && !u.disabled
                  ? [{ label: "Nouveau mot de passe", icon: "link" as const, onPick: () => reset.mutate({ id: u.id, name: u.name }) }]
                  : []),
                u.disabled
                  ? { label: "Réactiver le compte", icon: "check", onPick: () => change.mutate({ id: u.id, name: u.name, disabled: false }) }
                  : { label: "Désactiver le compte", icon: "lock", danger: true, onPick: () => change.mutate({ id: u.id, name: u.name, disabled: true }) }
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
  if (user.role !== "admin") return <Empty title="Cette page est réservée aux admins" />
  return (
    <main className="main narrow">
      <PageHead title="Équipe" echo actions={<Button kind="primary" icon="plus" onClick={() => setInviting(true)}>Inviter</Button>}>
        Le rôle vaut pour toute l'instance. Chaque collection peut ensuite ouvrir ou fermer ses droits.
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
