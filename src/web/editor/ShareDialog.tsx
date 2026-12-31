import { useQuery } from "@tanstack/react-query"
import { useEffect, useRef, useState } from "react"
import { type Access, allows, type DrawingSummary, type LinkAccess, type Member, type ShareLink, type User } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { plural, quoted, t } from "../i18n.ts"
import { Icon } from "../icons.tsx"
import { InviteForm, Pending, useInviteLinks } from "../pages/Invitations.tsx"
import { CopyButton, RIGHTS } from "../pages/parts.tsx"
import { audience, client, refresh } from "../queries.ts"
import { Bones, Button, Dialog, Field, PersonLine, Select, Toggle, useSay } from "../ui.tsx"

const LEVELS: ReadonlyArray<readonly [Access, string]> = [["read", RIGHTS.read], ["comment", RIGHTS.comment], ["edit", RIGHTS.edit], ["manage", RIGHTS.manage]]
const LINK_LEVELS: ReadonlyArray<readonly [LinkAccess, string]> = [["read", t("View only")], ["comment", t("Can comment")], ["edit", t("Can edit")]]
const TOUCHED = ["drawing-members", "drawings"]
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
  const list = useQuery(audience(drawing.id))
  const [busy, act] = useAct()
  const say = useSay()
  const links = useInviteLinks()

  const right = (m: Member) => {
    if (m.user.id === drawing.workspace.id) return <span className="muted small right">{t("Owner")}</span>
    if (m.inherited) return <span className="muted small right">{t("{right}, through the workspace", { right: RIGHTS[m.access] })}</span>
    return (
      <Select
        label={t("Rights of {name}", { name: m.user.name })}
        className="select quiet"
        value={m.access}
        disabled={busy}
        options={[...LEVELS.filter(([v]) => allows(drawing.access, v) || v === m.access), ["", t("Remove")]]}
        onPick={(v) =>
          void act(async () => {
            const at = { params: { ...params, user: m.user.id } }
            await (v === "" ? run(api.sharing.removeMember(at)) : run(api.sharing.setMember({ ...at, payload: { access: v as Access } })))
            await refresh(...TOUCHED)
          })}
      />
    )
  }
  const direct = list.data?.filter((m) => !m.inherited || m.access === "manage" || m.user.id === user?.id) ?? []
  const inherited = (list.data?.length ?? 0) - direct.length
  return (
    <section className="share-people">
      <InviteForm send={(payload) => run(api.sharing.invite({ params, payload }))} keys={TOUCHED} links={links} onAdded={() => say(t("Added to the drawing"))} />
      {list.isPending && <Bones rows={3} faces />}
      {list.isError && <p className="muted">{list.error.message}</p>}
      <ul className="list">
        {direct.map((m) => (
          <li key={m.user.id}>
            {m.user.id === user?.id
              ? <PersonLine person={{ ...m.user, name: t("{name} (you)", { name: m.user.name }) }} />
              : <PersonLine person={m.user} under={m.email} />}
            {right(m)}
          </li>
        ))}
      </ul>
      {inherited > 0 && (
        <p className="muted small">
          {plural(
            inherited,
            "{n} other person of the workspace also has access.",
            "{n} other people of the workspace also have access."
          )}
        </p>
      )}
      <Pending links={links} filter={(i) => i.drawingId === drawing.id} />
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
  // Closing the window with a password typed and not confirmed: the link is open, and one may believe the opposite.
  const forgotten = useRef(false)
  forgotten.current = asking && password !== ""
  useEffect(() => () => {
    if (forgotten.current) say.error(new Error(t("The link has no password: Protect was not pressed.")))
  }, [say])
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
      // Another setting leaves a password being typed where it is.
      if (change.password === undefined) return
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
        <div key="make"><Button kind="primary" icon="link" busy={busy} onClick={() => void save({})}>{t("Create a link")}</Button></div>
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
          label={t("Expiry date")}
          checked={current.expiresAt !== null}
          disabled={busy}
          onToggle={(on) => void save({ expiresAt: on ? new Date(Date.now() + 30 * DAY) : null })}
          aside={current.expiresAt !== null && (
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
        />
        <Toggle
          label={t("Protect with a password")}
          bare={asking}
          checked={current.hasPassword || asking}
          disabled={busy}
          onToggle={(on) => {
            if (on) setAsking(true)
            else if (current.hasPassword) void save({ password: null })
            else setAsking(false)
          }}
          aside={asking && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void save({ password })
              }}
            >
              <Field label={t("Password of the link")} hidden type="text" autoComplete="off" autoFocus minLength={8} maxLength={200} required placeholder={t("At least 8 characters")} value={password} onChange={(e) => setPassword(e.target.value)} />
              <Button type="submit" kind="primary" busy={busy} title={t("Until you press Protect, the link opens without a password.")}>{t("Protect")}</Button>
            </form>
          )}
        />
        <Toggle
          label={t("Allow comments without an account")}
          checked={current.guestComments}
          disabled={busy}
          onToggle={(on) => void save({ guestComments: on })}
        />
      </div>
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
      <details className="share-embed">
        <summary><Icon name="next" />{t("Embed in a page")}</summary>
        <textarea
          className="input mono"
          aria-label={t("Embed in a page")}
          readOnly
          rows={4}
          value={`<iframe src="${location.origin}/e/${current.token}" width="800" height="500" style="border:0"></iframe>`}
          onFocus={(e) => e.target.select()}
        />
      </details>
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
