import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import type { Invite, LinkAccess } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { plural, t } from "../i18n.ts"
import { invites } from "../queries.ts"
import { Button, copyText, Field, Menu, Select, useSay } from "../ui.tsx"
import { useChange } from "./actions.tsx"
import { RIGHTS, ROLES } from "./parts.tsx"

const LEVELS: ReadonlyArray<readonly [LinkAccess, string]> = [["read", RIGHTS.read], ["comment", RIGHTS.comment], ["edit", RIGHTS.edit]]
export const asLinkAccess = (value: string): LinkAccess => LEVELS.find(([level]) => level === value)?.[0] ?? "read"

/** The addresses given during this visit: the server says each of them once. */
export const useInviteLinks = () => {
  const [all, setAll] = useState<Readonly<Record<string, string>>>({})
  const say = useSay()
  const copy = (url: string) => copyText(url).then(() => say(t("Invitation copied")), say.error)
  const keep = ({ email, id, url }: Invite) => {
    if (url === null) return
    setAll((was) => ({ ...was, [id]: url }))
    say(t("{email} has no account yet. Send them the link yourself.", { email }), { label: t("Copy the link"), run: () => void copy(url) })
  }
  return { all, copy, keep }
}
type InviteLinks = ReturnType<typeof useInviteLinks>

/**
 * Lets somebody in by their address. People who already have an account are in
 * at once; for the others there is a link to send, kept in their line of `Pending`.
 * `keys` are the lists to read again.
 */
export const InviteForm = ({ keys, links, onAdded, send }: {
  readonly send: (input: { readonly email: string; readonly access: LinkAccess }) => Promise<{ readonly invite: Invite | null }>
  readonly keys: ReadonlyArray<string>
  readonly links: InviteLinks
  readonly onAdded: () => void
}) => {
  const [email, setEmail] = useState("")
  const [access, setAccess] = useState<LinkAccess>("edit")
  const invite = useChange(send, [...keys, "invites"], (result) => {
    setEmail("")
    if (result.invite === null) onAdded()
    else links.keep(result.invite)
  })
  return (
    <form
      className="invite-line"
      onSubmit={(e) => {
        e.preventDefault()
        invite.mutate({ email: email.trim(), access })
      }}
    >
      <Field label={t("Invite by e-mail address")} hidden type="email" required placeholder={t("Invite by e-mail address")} value={email} onChange={(e) => setEmail(e.target.value)} />
      <Select label={t("Rights of the person invited")} className="select quiet" value={access} options={LEVELS} onPick={(v) => setAccess(asLinkAccess(v))} />
      <Button type="submit" kind="primary" busy={invite.isPending}>{t("Invite")}</Button>
    </form>
  )
}

const expiry = (invite: Invite): string => {
  const hours = (invite.expiresAt.getTime() - Date.now()) / 3_600_000
  if (hours <= 0) return t("link expired")
  return hours < 24 ? t("expires in less than a day") : plural(Math.round(hours / 24), "expires in {n} day", "expires in {n} days")
}

/** Invitations nobody has used yet. Shows nothing when there are none. */
export const Pending = ({ filter, links }: { readonly links: InviteLinks; readonly filter: (invite: Invite) => boolean }) => {
  const all = useQuery(invites)
  const renew = useChange((id: string) => run(api.people.renewInvite({ params: { id } })), ["invites"], links.keep)
  const cancel = useChange((id: string) => run(api.people.cancelInvite({ params: { id } })), ["invites"])
  const shown = all.data?.filter(filter) ?? []
  if (shown.length === 0) return null
  return (
    <section className="stack" aria-label={t("Pending invitations")}>
      <h3>{t("Pending invitations")}</h3>
      <ul className="list">
        {shown.map((i) => (
          <li key={i.id}>
            <div className="grow">
              <strong className="clip">{i.email}</strong>
              <div className="muted small">
                {t("{right}, {expiry}", { right: i.drawingId === null && i.workspaceId === null ? ROLES[i.role] : RIGHTS[i.access], expiry: expiry(i) })}
              </div>
            </div>
            {links.all[i.id] !== undefined && <Button icon="copy" onClick={() => void links.copy(links.all[i.id]!)}>{t("Copy the link")}</Button>}
            <Menu
              label={t("Actions on the invitation of {email}", { email: i.email })}
              items={[
                { label: t("New link"), icon: "link", onPick: () => renew.mutate(i.id) },
                { label: t("Cancel the invitation"), icon: "close", danger: true, onPick: () => cancel.mutate(i.id) }
              ]}
            />
          </li>
        ))}
      </ul>
    </section>
  )
}
