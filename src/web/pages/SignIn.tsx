import { useQuery } from "@tanstack/react-query"
import { getRouteApi, useRouter } from "@tanstack/react-router"
import { type ComponentProps, type ReactNode, useEffect, useState } from "react"
import type { Role } from "../../shared/Domain.ts"
import { api, ApiError, raw, run } from "../api.ts"
import { date } from "../format.ts"
import { heard, named, quoted, t } from "../i18n.ts"
import { Icon, Mark } from "../icons.tsx"
import { me } from "../queries.ts"
import { Button, Field, Loading, Notice } from "../ui.tsx"
import { OtherLanguage, useTitle } from "./parts.tsx"
import "./pages.css"

const resetRoute = getRouteApi("/password/$token")
const signInRoute = getRouteApi("/sign-in")
const invitationRoute = getRouteApi("/invitation/$token")

const REFUSALS: Readonly<Record<string, string>> = {
  invitation: t("We know who you are, but no invitation is waiting for you here. Ask an admin of this instance for a link."),
  disabled: t("Your account is disabled. An admin of this instance can enable it again."),
  expired: t("Signing in took too long or was interrupted. Start again."),
  provider: t("The sign-in service did not answer as expected. Try again in a moment, and tell an admin if it goes on."),
  email: t("The sign-in service did not send your e-mail address. Obstilidraw needs it to recognize you."),
  unverified: t("The sign-in service has not verified your e-mail address. Verify it there, or ask an admin."),
  taken: t("An account already exists with your e-mail address, but the sign-in service has not confirmed that it is yours.")
}

const Frame = ({ children, foot }: { readonly children: ReactNode; readonly foot?: string | undefined }) => (
  <main className="sign-in">
    <div className="sign-brand"><Mark size={48} /><span>Obstilidraw</span></div>
    {children}
    {foot !== undefined && <p className="muted small">{foot}</p>}
    <OtherLanguage />
  </main>
)

const Continue = ({ href, label }: { readonly href: string; readonly label: string }) => (
  <a className="sign-link" href={href}>
    <Icon name="lock" />
    <span>{label}</span>
  </a>
)

/** The same rule as the server: only paths of this site. */
const localPath = (to: string | undefined) => (to !== undefined && /^\/(?![/\\])[^\s\\]*$/.test(to) ? to : "/")

const NAME = { name: "name", label: t("Your name"), autoComplete: "name", maxLength: 100 }
const EMAIL = { name: "email", label: t("E-mail address"), type: "email", autoComplete: "username", maxLength: 200 }
const PASSWORD = { name: "password", label: t("Password"), type: "password", autoComplete: "current-password", maxLength: 200 }
const NEW_PASSWORD = { ...PASSWORD, autoComplete: "new-password", minLength: 10, hint: t("At least 10 characters. A sentence is easier to remember.") }

/** Sends its fields as JSON, then opens the page the server answers with. */
const PasswordForm = ({ action, extra = {}, fields, send, to }: {
  readonly action: string
  readonly extra?: Readonly<Record<string, unknown>>
  readonly fields: ReadonlyArray<ComponentProps<typeof Field>>
  readonly send: string
  /** Where to go when the server has no better idea. */
  readonly to: string
}) => {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  return (
    <form
      className="sign-form"
      onSubmit={async (e) => {
        e.preventDefault()
        const values = Object.fromEntries(new FormData(e.currentTarget))
        setBusy(true)
        setProblem(null)
        try {
          const response = await raw(action, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ...values, ...extra })
          })
          const answer = (await response.json()) as { readonly to: string }
          // A full load: nothing the previous person had on screen may stay.
          window.location.assign(answer.to === "/" ? to : answer.to)
        } catch (error) {
          setProblem(error instanceof Error ? error.message : t("Signing in failed. Start again."))
          setBusy(false)
        }
      }}
    >
      {fields.map((f, i) => <Field key={f.label} required autoFocus={i === 0 && f.readOnly !== true} {...f} />)}
      <Button type="submit" kind="primary" busy={busy}>{send}</Button>
      {problem !== null && <Notice tone="warn">{problem}</Notice>}
    </form>
  )
}

/** `to` may carry a search, which a typed navigation would not read. */
const Leave = ({ to }: { readonly to: string }) => {
  const router = useRouter()
  useEffect(() => router.history.replace(to), [router, to])
  return <Loading wide />
}

export const SignInPage = () => {
  useTitle(t("Sign-in"))
  const { refused, to } = signInRoute.useSearch()
  const known = useQuery(me)
  const path = localPath(to)
  if (known.isPending) return <Loading wide />
  if (known.data?.user != null && refused === undefined) return <Leave to={path} />
  const instance = known.data?.instance
  if (instance?.setup === true) {
    return (
      <Frame foot={t("Instance {name}", { name: instance.name })}>
        <h1>{t("Welcome. Create the first account: it will be the admin of this instance.")}</h1>
        <PasswordForm action="/auth/setup" fields={[NAME, EMAIL, NEW_PASSWORD]} send={t("Create my account")} to={path} />
        {instance.loginLabel !== null && <Continue href={`/auth/login?to=${encodeURIComponent(path)}`} label={heard(instance.loginLabel)} />}
      </Frame>
    )
  }
  return (
    <Frame foot={instance && t("Instance {name}", { name: instance.name })}>
      <h1>{t("Draw together, on your own server.")}</h1>
      {refused !== undefined && (
        <Notice tone="warn">{REFUSALS[refused] ?? t("Signing in failed. Start again.")}</Notice>
      )}
      {instance === undefined && <Notice tone="warn">{known.error?.message ?? t("The server cannot be reached.")}</Notice>}
      {instance?.passwords === true && (
        <>
          <PasswordForm action="/auth/password" extra={{ invite: null }} fields={[EMAIL, PASSWORD]} send={t("Sign in")} to={path} />
          <p className="muted small">{t("Forgot your password? Ask an admin for a link.")}</p>
        </>
      )}
      {instance?.loginLabel != null && <Continue href={`/auth/login?to=${encodeURIComponent(path)}`} label={heard(instance.loginLabel)} />}
    </Frame>
  )
}

export const ResetPage = () => {
  useTitle(t("New password"))
  const { token } = resetRoute.useParams()
  return (
    <Frame>
      <h1>{t("Choose your new password.")}</h1>
      <PasswordForm
        action="/auth/reset"
        extra={{ token }}
        fields={[{ ...NEW_PASSWORD, label: t("New password") }]}
        send={t("Save and sign in")}
        to="/"
      />
    </Frame>
  )
}

const ALLOWED: Record<Role, (n: number) => string> = {
  read: (n) => t("You will be able to view and comment on its {n} drawings.", { n }),
  edit: (n) => t("You will be able to edit its {n} drawings.", { n }),
  admin: (n) => t("You will be able to edit its {n} drawings and manage the instance.", { n })
}

export const InvitationPage = () => {
  useTitle("Invitation")
  const { token } = invitationRoute.useParams()
  const known = useQuery(me)
  const [member, setMember] = useState(false)
  const invite = useQuery({
    queryKey: ["invitation", token],
    queryFn: () => run(api.people.showInvite({ params: { token } })),
    staleTime: Infinity
  })
  if (invite.isPending || known.isPending) return <Loading wide />
  const instance = known.data?.instance
  if (invite.isError) {
    const gone = invite.error instanceof ApiError && invite.error.kind === "NotFound"
    return (
      <Frame foot={instance && t("Instance {name}", { name: instance.name })}>
        <h1>{invite.error.message}.</h1>
        {gone && <p className="muted">{t("Ask the person who invited you for a new link, or sign in if you already have an account.")}</p>}
        <Continue href="/sign-in" label={t("Sign in")} />
      </Frame>
    )
  }
  const { drawings, email, expiresAt, role, target } = invite.data
  const from = named(invite.data.from)
  // A single drawing and a collection holding one are not told apart by the server.
  const several = target !== null && drawings > 1
  return (
    <Frame foot={instance && t("Instance {name}, invitation valid until {date}", { name: instance.name, date: date(expiresAt) })}>
      <h1>
        {target === null
          ? t("{name} invites you to {place}.", { name: from, place: instance?.name ?? "Obstilidraw" })
          : several ? t("{name} invites you to the collection {place}.", { name: from, place: named(target) })
          : t("{name} invites you to {place}.", { name: from, place: quoted(target) })}
        {several && <><br />{ALLOWED[role](drawings)}</>}
      </h1>
      {instance?.passwords === true && (
        <>
          {member
            ? <PasswordForm key="member" action="/auth/password" extra={{ invite: token }} fields={[EMAIL, PASSWORD]} send={t("Sign in and accept")} to="/" />
            : (
              <PasswordForm
                key="new"
                action="/auth/join"
                extra={{ invite: token, email: undefined }}
                fields={[{ ...EMAIL, value: email, readOnly: true }, { ...NAME, autoFocus: true }, NEW_PASSWORD]}
                send={t("Create my account")}
                to="/"
              />
            )}
          <Button onClick={() => setMember(!member)}>{member ? t("I do not have an account yet") : t("I already have an account")}</Button>
        </>
      )}
      {instance?.loginLabel != null && <Continue href={`/auth/login?invite=${encodeURIComponent(token)}`} label={heard(instance.loginLabel)} />}
    </Frame>
  )
}
