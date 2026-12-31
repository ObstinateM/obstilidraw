import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import type { Invite, LinkAccess } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { date } from "../format.ts"
import { plural, rich, t } from "../i18n.ts"
import { invites } from "../queries.ts"
import { Button, Field, Menu, Select } from "../ui.tsx"
import { useChange } from "./actions.tsx"
import { CopyField, RIGHTS, ROLES } from "./parts.tsx"

const LEVELS: ReadonlyArray<readonly [LinkAccess, string]> = [["read", RIGHTS.read], ["comment", RIGHTS.comment], ["edit", RIGHTS.edit]]
export const asLinkAccess = (value: string): LinkAccess => LEVELS.find(([level]) => level === value)?.[0] ?? "read"

/**
 * Lets somebody in by their address. People who already have an account are in
 * at once; for the others there is a link to send. `keys` are the lists to read again.
 */
export const InviteForm = ({ keys, onAdded, send }: {
  readonly send: (input: { readonly email: string; readonly access: LinkAccess }) => Promise<{ readonly invite: Invite | null }>
  readonly keys: ReadonlyArray<string>
  readonly onAdded: () => void
}) => {
  const [email, setEmail] = useState("")
  const [access, setAccess] = useState<LinkAccess>("edit")
  const [made, setMade] = useState<Invite | null>(null)
  const invite = useChange(send, [...keys, "invites"], (result) => {
    setMade(result.invite)
    setEmail("")
    if (result.invite === null) onAdded()
  })
  return (
    <>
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
      {made?.url != null && <InviteBox invite={made} />}
    </>
  )
}

const InviteBox = ({ invite }: { readonly invite: Invite }) => (
  <div className="box stack">
    <p>
      {rich("{email} does not have an account yet. Send them this address, valid until {date}. Obstilidraw does not send e-mail.", {
        email: <strong>{invite.email}</strong>,
        date: date(invite.expiresAt)
      })}
    </p>
    <CopyField label={t("Invitation address")} value={invite.url ?? ""} done={t("Invitation copied")} />
  </div>
)

const expiry = (invite: Invite): string => {
  const hours = (invite.expiresAt.getTime() - Date.now()) / 3_600_000
  if (hours <= 0) return t("link expired")
  return hours < 24 ? t("expires in less than a day") : plural(Math.round(hours / 24), "expires in {n} day", "expires in {n} days")
}

/** Invitations nobody has used yet. Shows nothing when there are none. */
export const Pending = ({ filter }: { readonly filter: (invite: Invite) => boolean }) => {
  const all = useQuery(invites)
  const [renewed, setRenewed] = useState<Invite | null>(null)
  const renew = useChange((id: string) => run(api.people.renewInvite({ params: { id } })), ["invites"], setRenewed)
  const cancel = useChange((id: string) => run(api.people.cancelInvite({ params: { id } })), ["invites"], () => setRenewed(null))
  const shown = all.data?.filter(filter) ?? []
  if (shown.length === 0) return null
  return (
    <section className="stack" aria-label={t("Pending invitations")}>
      <h3>{t("Pending invitations")}</h3>
      {renewed !== null && <InviteBox invite={renewed} />}
      <ul className="list">
        {shown.map((i) => (
          <li key={i.id}>
            <div className="grow">
              <strong className="clip">{i.email}</strong>
              <div className="muted small">
                {t("{right}, {expiry}", { right: i.drawingId === null && i.workspaceId === null ? ROLES[i.role] : RIGHTS[i.access], expiry: expiry(i) })}
              </div>
            </div>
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
