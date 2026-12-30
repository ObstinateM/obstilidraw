import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { type Access, allows, type DrawingSummary, type Invite, type Member, type ShareLink, type User } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { date, plural } from "../format.ts"
import { Icon } from "../icons.tsx"
import { CopyButton, CopyField } from "../pages/parts.tsx"
import { client, refresh } from "../queries.ts"
import { Avatar, Button, Dialog, Field, Loading, Select, Toggle, useSay } from "../ui.tsx"

const LEVELS: ReadonlyArray<readonly [Access, string]> = [["read", "Lecture"], ["comment", "Commentaire"], ["edit", "Édition"], ["manage", "Gestion"]]
type LinkAccess = ShareLink["access"]
const LINK_LEVELS: ReadonlyArray<readonly [LinkAccess, string]> = [["read", "Lecture seule"], ["comment", "Commentaire"], ["edit", "Édition"]]
const DAY = 24 * 3600 * 1000

const useAct = () => {
  const [busy, setBusy] = useState(false)
  const say = useSay()
  return [busy, async (job: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await job()
    } catch (error) {
      say.error(error)
    } finally {
      setBusy(false)
    }
  }] as const
}

const Members = ({ drawing, user }: { readonly drawing: DrawingSummary; readonly user: User | null }) => {
  const params = { id: drawing.id }
  const list = useQuery({ queryKey: ["drawing-members", drawing.id], queryFn: () => run(api.sharing.members({ params })) })
  const [email, setEmail] = useState("")
  const [access, setAccess] = useState<LinkAccess>("edit")
  const [invited, setInvited] = useState<Invite | null>(null)
  const [busy, act] = useAct()
  const say = useSay()
  const again = () => refresh("drawing-members", "drawings")

  const right = (m: Member) => {
    if (m.inherited) return <span className="muted small">{m.access === "manage" ? "Admin" : `${LEVELS.find(([v]) => v === m.access)?.[1]}, par la collection`}</span>
    return (
      <Select
        label={`Droit de ${m.user.name}`}
        value={m.access}
        disabled={busy}
        options={[...LEVELS.filter(([v]) => allows(drawing.access, v) || v === m.access), ["", "Retirer"]]}
        onPick={(v) =>
          void act(async () => {
            const at = { params: { ...params, user: m.user.id } }
            await (v === "" ? run(api.sharing.removeMember(at)) : run(api.sharing.setMember({ ...at, payload: { access: v as Access } })))
            await again()
          })}
      />
    )
  }
  const direct = list.data?.filter((m) => !m.inherited || m.access === "manage" || m.user.id === user?.id) ?? []
  const inherited = (list.data?.length ?? 0) - direct.length
  return (
    <section className="share-people">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void act(async () => {
            const { invite } = await run(api.sharing.invite({ params, payload: { email: email.trim(), access } }))
            setInvited(invite)
            if (invite === null) say("Ajouté au dessin")
            setEmail("")
            await again()
          })
        }}
      >
        <Field label="Inviter par adresse e-mail" type="email" required placeholder="theo@example.fr" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Select label="Droit de la personne invitée" value={access} options={LEVELS.slice(0, 3)} onPick={(v) => setAccess(v as LinkAccess)} />
        <Button type="submit" kind="primary" busy={busy} disabled={email.trim() === ""}>Inviter</Button>
      </form>
      {invited?.url != null && (
        <div className="box stack">
          <p><strong>{invited.email}</strong> n'a pas encore de compte. Envoyez-lui cette adresse, valable jusqu'au {date(invited.expiresAt)}. Obstilidraw n'envoie pas d'e-mail.</p>
          <CopyField label="Adresse d'invitation" value={invited.url} done="Invitation copiée" />
        </div>
      )}
      {list.isPending && <Loading />}
      {list.isError && <p className="muted">{list.error.message}</p>}
      <ul className="members">
        {direct.map((m) => (
          <li key={m.user.id}>
            <Avatar person={m.user} size={34} />
            <div className="grow">
              <div className="clip">{m.user.id === user?.id ? `${m.user.name} (vous)` : m.user.name}</div>
              <div className="muted small clip">{m.email}</div>
            </div>
            {right(m)}
          </li>
        ))}
      </ul>
      {inherited > 0 && (
        <p className="muted small">
          {plural(inherited, "autre membre", "autres membres")} de la collection {drawing.collectionName} y {inherited > 1 ? "ont" : "a"} aussi accès.
        </p>
      )}
    </section>
  )
}

const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`

const PublicLink = ({ id }: { readonly id: string }) => {
  const params = { id }
  const key = ["link", id]
  const link = useQuery({ queryKey: key, queryFn: () => run(api.sharing.link({ params })) })
  const [asking, setAsking] = useState(false)
  const [password, setPassword] = useState("")
  const [busy, act] = useAct()
  const say = useSay()
  const current = link.data ?? null
  const save = (change: Partial<Pick<ShareLink, "access" | "guestComments" | "expiresAt">> & { password?: string | null }) =>
    act(async () => {
      const { password: _, ...shown } = change
      // The switch moves under the finger; the server confirms, or it moves back.
      if (current !== null) client.setQueryData(key, { ...current, ...shown })
      client.setQueryData(key, await run(api.sharing.setLink({
        params,
        payload: {
          access: current?.access ?? "read",
          guestComments: current?.guestComments ?? false,
          expiresAt: current?.expiresAt ?? null,
          ...change
        }
      })).catch((error) => {
        client.setQueryData(key, current)
        throw error
      }))
      setAsking(false)
      setPassword("")
    })

  if (link.isPending) return <section className="share-link"><Loading /></section>
  if (link.isError) return <section className="share-link"><p className="muted">{link.error.message}</p></section>
  const title = <h3 className="row"><Icon name="link" />Lien public</h3>
  if (current === null) {
    return (
      <section className="share-link">
        {title}
        <p className="muted">Les personnes qui ont l'adresse ouvrent le dessin sans compte. Vous pouvez la révoquer à tout moment.</p>
        <div><Button kind="primary" icon="link" busy={busy} onClick={() => void save({})}>Créer un lien</Button></div>
      </section>
    )
  }
  const address = `${location.origin}/l/${current.token}`
  return (
    <section className="share-link">
      {title}
      <Select label="Droit du lien" className="select full" value={current.access} disabled={busy} options={LINK_LEVELS} onPick={(v) => void save({ access: v as LinkAccess })} />
      <div className="copy-field">
        <Field label="Adresse" hidden readOnly value={address} onFocus={(e) => e.target.select()} />
        <CopyButton text={address} done="Lien copié" />
      </div>
      <div>
        <Toggle
          label={current.expiresAt === null ? "Expiration" : `Expire le ${date(current.expiresAt)}`}
          checked={current.expiresAt !== null}
          disabled={busy}
          onToggle={(on) => void save({ expiresAt: on ? new Date(Date.now() + 30 * DAY) : null })}
        />
        {current.expiresAt !== null && (
          <Field
            label="Dernier jour"
            hidden
            type="date"
            min={dayOf(new Date())}
            value={dayOf(current.expiresAt)}
            onChange={(e) => {
              if (e.target.value !== "") void save({ expiresAt: new Date(`${e.target.value}T23:59:59`) })
            }}
          />
        )}
        <Toggle
          label="Protéger par un mot de passe"
          checked={current.hasPassword || asking}
          disabled={busy}
          onToggle={(on) => {
            if (on) setAsking(true)
            else if (current.hasPassword) void save({ password: null })
            else setAsking(false)
          }}
        />
        {asking && (
          <form
            className="copy-field"
            onSubmit={(e) => {
              e.preventDefault()
              void save({ password })
            }}
          >
            <Field label="Mot de passe du lien" hidden type="text" autoComplete="off" autoFocus minLength={8} maxLength={200} required placeholder="Au moins 8 caractères" value={password} onChange={(e) => setPassword(e.target.value)} />
            <Button type="submit" kind="primary" busy={busy}>Protéger</Button>
          </form>
        )}
        <Toggle
          label="Autoriser les commentaires sans compte"
          checked={current.guestComments}
          disabled={busy}
          onToggle={(on) => void save({ guestComments: on })}
        />
      </div>
      <label className="stack tight small">
        <strong>Intégrer dans une page</strong>
        <textarea
          className="input mono"
          readOnly
          rows={5}
          value={`<iframe src="${location.origin}/e/${current.token}" width="800" height="500" style="border:0"></iframe>`}
          onFocus={(e) => e.target.select()}
        />
      </label>
      <div className="row wrap">
        <a className="btn soft" href={address} target="_blank" rel="noreferrer"><Icon name="eye" /><span>Voir comme un visiteur</span></a>
        <Button
          kind="danger"
          busy={busy}
          onClick={() => void act(async () => {
            await run(api.sharing.revokeLink({ params }))
            client.setQueryData(key, null)
            say("Lien révoqué : l'adresse ne fonctionne plus")
          })}
        >
          Révoquer
        </Button>
      </div>
    </section>
  )
}

export const ShareDialog = ({ drawing, onClose, user }: { readonly drawing: DrawingSummary; readonly user: User | null; readonly onClose: () => void }) => (
  <Dialog title={`Partager « ${drawing.title} »`} width={860} onClose={onClose}>
    <div className="share">
      <Members drawing={drawing} user={user} />
      <PublicLink id={drawing.id} />
    </div>
  </Dialog>
)
