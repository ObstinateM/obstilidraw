import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { type Access, allows, type DrawingSummary, type Invite, type Member, type ShareLink, type User } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { date } from "../format.ts"
import { named, plural, quoted, rich, t } from "../i18n.ts"
import { Icon } from "../icons.tsx"
import { CopyButton, CopyField } from "../pages/parts.tsx"
import { client, refresh } from "../queries.ts"
import { Bones, Button, Dialog, Field, PersonLine, Select, Toggle, useSay } from "../ui.tsx"

const LEVELS: ReadonlyArray<readonly [Access, string]> = [["read", t("Can view")], ["comment", t("Can comment")], ["edit", t("Can edit")], ["manage", t("Can manage")]]
type LinkAccess = ShareLink["access"]
const LINK_LEVELS: ReadonlyArray<readonly [LinkAccess, string]> = [["read", t("View only")], ["comment", t("Can comment")], ["edit", t("Can edit")]]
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
    if (m.inherited) return <span className="muted small">{m.access === "manage" ? "Admin" : t("{right}, through the collection", { right: LEVELS.find(([v]) => v === m.access)?.[1] ?? "" })}</span>
    return (
      <Select
        label={t("Rights of {name}", { name: m.user.name })}
        value={m.access}
        disabled={busy}
        options={[...LEVELS.filter(([v]) => allows(drawing.access, v) || v === m.access), ["", t("Remove")]]}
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
        className="copy-line"
        onSubmit={(e) => {
          e.preventDefault()
          void act(async () => {
            const { invite } = await run(api.sharing.invite({ params, payload: { email: email.trim(), access } }))
            setInvited(invite)
            if (invite === null) say(t("Added to the drawing"))
            setEmail("")
            await again()
          })
        }}
      >
        <Field label={t("Invite by e-mail address")} type="email" required placeholder={t("theo@example.com")} value={email} onChange={(e) => setEmail(e.target.value)} />
        <Select label={t("Rights of the person invited")} value={access} options={LEVELS.slice(0, 3)} onPick={(v) => setAccess(v as LinkAccess)} />
        <Button type="submit" kind="primary" busy={busy} disabled={email.trim() === ""}>{t("Invite")}</Button>
      </form>
      {invited?.url != null && (
        <div className="box stack">
          <p>
            {rich("{email} does not have an account yet. Send them this address, valid until {date}. Obstilidraw does not send e-mail.", {
              email: <strong>{invited.email}</strong>,
              date: date(invited.expiresAt)
            })}
          </p>
          <CopyField label={t("Invitation address")} value={invited.url} done={t("Invitation copied")} />
        </div>
      )}
      {list.isPending && <Bones rows={3} faces />}
      {list.isError && <p className="muted">{list.error.message}</p>}
      <ul className="list">
        {direct.map((m) => (
          <li key={m.user.id}>
            <PersonLine person={m.user.id === user?.id ? { ...m.user, name: t("{name} (you)", { name: m.user.name }) } : m.user} under={m.email} />
            {right(m)}
          </li>
        ))}
      </ul>
      {inherited > 0 && (
        <p className="muted small">
          {plural(
            inherited,
            "{n} other member of the collection {name} also has access.",
            "{n} other members of the collection {name} also have access.",
            { name: named(drawing.collectionName) }
          )}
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

  if (link.isPending) return <section className="share-link"><Bones rows={3} faces /></section>
  if (link.isError) return <section className="share-link"><p className="muted">{link.error.message}</p></section>
  const title = <h3 className="row"><Icon name="link" />{t("Public link")}</h3>
  if (current === null) {
    return (
      <section className="share-link">
        {title}
        <p className="muted">{t("Anyone with the address opens the drawing without an account. You can revoke it at any time.")}</p>
        <div><Button kind="primary" icon="link" busy={busy} onClick={() => void save({})}>{t("Create a link")}</Button></div>
      </section>
    )
  }
  const address = `${location.origin}/l/${current.token}`
  return (
    <section className="share-link">
      {title}
      <Select label={t("Rights of the link")} className="select full" value={current.access} disabled={busy} options={LINK_LEVELS} onPick={(v) => void save({ access: v as LinkAccess })} />
      <div className="copy-line">
        <Field label={t("Address")} hidden readOnly value={address} onFocus={(e) => e.target.select()} />
        <CopyButton text={address} done={t("Link copied")} />
      </div>
      <div>
        <Toggle
          label={current.expiresAt === null ? t("Expiry date") : t("Expires on {date}", { date: date(current.expiresAt) })}
          checked={current.expiresAt !== null}
          disabled={busy}
          onToggle={(on) => void save({ expiresAt: on ? new Date(Date.now() + 30 * DAY) : null })}
        />
        {current.expiresAt !== null && (
          <Field
            label={t("Last day")}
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
          label={t("Protect with a password")}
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
            className="copy-line"
            onSubmit={(e) => {
              e.preventDefault()
              void save({ password })
            }}
          >
            <Field label={t("Password of the link")} hidden type="text" autoComplete="off" autoFocus minLength={8} maxLength={200} required placeholder={t("At least 8 characters")} value={password} onChange={(e) => setPassword(e.target.value)} />
            <Button type="submit" kind="primary" busy={busy}>{t("Protect")}</Button>
          </form>
        )}
        <Toggle
          label={t("Allow comments without an account")}
          checked={current.guestComments}
          disabled={busy}
          onToggle={(on) => void save({ guestComments: on })}
        />
      </div>
      <label className="stack tight small">
        <strong>{t("Embed in a page")}</strong>
        <textarea
          className="input mono"
          readOnly
          rows={5}
          value={`<iframe src="${location.origin}/e/${current.token}" width="800" height="500" style="border:0"></iframe>`}
          onFocus={(e) => e.target.select()}
        />
      </label>
      <div className="row wrap">
        <a className="btn soft" href={address} target="_blank" rel="noreferrer"><Icon name="eye" /><span>{t("See it as a visitor")}</span></a>
        <Button
          kind="danger"
          busy={busy}
          onClick={() => void act(async () => {
            await run(api.sharing.revokeLink({ params }))
            client.setQueryData(key, null)
            say(t("Link revoked: the address no longer works"))
          })}
        >
          {t("Revoke")}
        </Button>
      </div>
    </section>
  )
}

export const ShareDialog = ({ drawing, onClose, user }: { readonly drawing: DrawingSummary; readonly user: User | null; readonly onClose: () => void }) => (
  <Dialog title={t("Share {title}", { title: quoted(drawing.title) })} width={860} onClose={onClose}>
    <div className="share">
      <Members drawing={drawing} user={user} />
      <PublicLink id={drawing.id} />
    </div>
  </Dialog>
)
