import { useQuery } from "@tanstack/react-query"
import { getRouteApi, useRouter } from "@tanstack/react-router"
import { type ComponentProps, type ReactNode, useEffect, useState } from "react"
import type { Role } from "../../shared/Domain.ts"
import { api, ApiError, raw, run } from "../api.ts"
import { date, plural } from "../format.ts"
import { Icon, Mark } from "../icons.tsx"
import { me } from "../queries.ts"
import { Button, Field, Loading } from "../ui.tsx"
import { useTitle } from "./parts.tsx"
import "./pages.css"

const resetRoute = getRouteApi("/mot-de-passe/$token")
const signInRoute = getRouteApi("/connexion")
const invitationRoute = getRouteApi("/invitation/$token")

const REFUSALS: Readonly<Record<string, string>> = {
  invitation: "Votre identité est reconnue, mais aucune invitation ne vous attend ici. Demandez un lien à un admin de cette instance.",
  disabled: "Votre compte a été désactivé. Un admin de cette instance peut le réactiver.",
  expired: "La connexion a pris trop de temps ou a été interrompue. Recommencez.",
  provider: "Le service de connexion n'a pas répondu correctement. Réessayez dans un instant, et prévenez un admin si cela continue.",
  email: "Le service de connexion n'a pas transmis votre adresse e-mail. Obstilidraw en a besoin pour vous reconnaître.",
  unverified: "Le service de connexion n'a pas confirmé votre adresse e-mail. Confirmez-la chez lui, ou demandez à un admin.",
  taken: "Un compte existe déjà avec votre adresse e-mail, mais le service de connexion n'a pas confirmé qu'elle est à vous."
}

const Frame = ({ children, foot }: { readonly children: ReactNode; readonly foot?: string | undefined }) => (
  <main className="sign-in">
    <div className="sign-brand"><Mark size={48} /><span>Obstilidraw</span></div>
    {children}
    {foot !== undefined && <p className="muted small">{foot}</p>}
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

const NAME = { name: "name", label: "Votre nom", autoComplete: "name", maxLength: 100 }
const EMAIL = { name: "email", label: "Adresse e-mail", type: "email", autoComplete: "username", maxLength: 200 }
const PASSWORD = { name: "password", label: "Mot de passe", type: "password", autoComplete: "current-password", maxLength: 200 }
const NEW_PASSWORD = { ...PASSWORD, autoComplete: "new-password", minLength: 10, hint: "10 caractères au moins. Une phrase est plus simple à retenir." }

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
          setProblem(error instanceof Error ? error.message : "La connexion n'a pas abouti. Recommencez.")
          setBusy(false)
        }
      }}
    >
      {problem !== null && <p className="refusal" role="alert">{problem}</p>}
      {fields.map((f, i) => <Field key={f.label} required autoFocus={i === 0 && f.readOnly !== true} {...f} />)}
      <Button type="submit" kind="primary" busy={busy}>{send}</Button>
    </form>
  )
}

/** `to` may carry a search, which a typed navigation would not read. */
const Leave = ({ to }: { readonly to: string }) => {
  const router = useRouter()
  useEffect(() => router.history.replace(to), [router, to])
  return <Loading />
}

export const SignInPage = () => {
  useTitle("Connexion")
  const { refus, to } = signInRoute.useSearch()
  const known = useQuery(me)
  const path = localPath(to)
  if (known.isPending) return <Loading />
  if (known.data?.user != null && refus === undefined) return <Leave to={path} />
  const instance = known.data?.instance
  if (instance?.setup === true) {
    return (
      <Frame foot={`Instance ${instance.name}`}>
        <h1>Bienvenue. Créez le premier compte : il sera admin de cette instance.</h1>
        <PasswordForm action="/auth/setup" fields={[NAME, EMAIL, NEW_PASSWORD]} send="Créer mon compte" to={path} />
        {instance.loginLabel !== null && <Continue href={`/auth/login?to=${encodeURIComponent(path)}`} label={instance.loginLabel} />}
      </Frame>
    )
  }
  return (
    <Frame foot={instance && `Instance ${instance.name}`}>
      <h1>Dessinez à plusieurs, chez vous.</h1>
      {refus !== undefined && (
        <p className="refusal" role="alert">{REFUSALS[refus] ?? "La connexion n'a pas abouti. Recommencez."}</p>
      )}
      {instance === undefined && <p className="refusal" role="alert">{known.error?.message ?? "Le serveur est injoignable."}</p>}
      {instance?.passwords === true && (
        <>
          <PasswordForm action="/auth/password" extra={{ invite: null }} fields={[EMAIL, PASSWORD]} send="Se connecter" to={path} />
          <p className="muted small">Mot de passe oublié ? Demandez un lien à un admin.</p>
        </>
      )}
      {instance?.loginLabel != null && <Continue href={`/auth/login?to=${encodeURIComponent(path)}`} label={instance.loginLabel} />}
    </Frame>
  )
}

export const ResetPage = () => {
  useTitle("Nouveau mot de passe")
  const { token } = resetRoute.useParams()
  return (
    <Frame>
      <h1>Choisissez votre nouveau mot de passe.</h1>
      <PasswordForm
        action="/auth/reset"
        extra={{ token }}
        fields={[{ ...NEW_PASSWORD, label: "Nouveau mot de passe" }]}
        send="Enregistrer et me connecter"
        to="/"
      />
    </Frame>
  )
}

const ALLOWED: Record<Role, (drawings: string) => string> = {
  read: (d) => `Vous pourrez voir et commenter ${d}.`,
  edit: (d) => `Vous pourrez modifier ${d}.`,
  admin: (d) => `Vous pourrez modifier ${d} et gérer l'instance.`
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
  if (invite.isPending || known.isPending) return <Loading />
  const instance = known.data?.instance
  if (invite.isError) {
    const gone = invite.error instanceof ApiError && invite.error.kind === "NotFound"
    return (
      <Frame foot={instance && `Instance ${instance.name}`}>
        <h1>{invite.error.message}.</h1>
        {gone && <p className="muted">Demandez un nouveau lien à la personne qui vous a invité, ou connectez-vous si vous avez déjà un compte.</p>}
        <Continue href="/connexion" label="Se connecter" />
      </Frame>
    )
  }
  const { drawings, email, expiresAt, from, role, target } = invite.data
  // A single drawing and a collection holding one are not told apart by the server.
  const several = target !== null && drawings > 1
  return (
    <Frame foot={instance && `Instance ${instance.name}, invitation valable jusqu'au ${date(expiresAt)}`}>
      <h1>
        {target === null
          ? `${from} vous invite sur ${instance?.name ?? "Obstilidraw"}.`
          : several ? `${from} vous invite dans la collection ${target}.` : `${from} vous invite sur « ${target} ».`}
        {several && <><br />{ALLOWED[role](`ses ${plural(drawings, "dessin")}`)}</>}
      </h1>
      {instance?.passwords === true && (
        <>
          {member
            ? <PasswordForm key="member" action="/auth/password" extra={{ invite: token }} fields={[EMAIL, PASSWORD]} send="Me connecter et accepter" to="/" />
            : (
              <PasswordForm
                key="new"
                action="/auth/join"
                extra={{ invite: token, email: undefined }}
                fields={[{ ...EMAIL, value: email, readOnly: true }, { ...NAME, autoFocus: true }, NEW_PASSWORD]}
                send="Créer mon compte"
                to="/"
              />
            )}
          <Button onClick={() => setMember(!member)}>{member ? "Je n'ai pas encore de compte" : "J'ai déjà un compte"}</Button>
        </>
      )}
      {instance?.loginLabel != null && <Continue href={`/auth/login?invite=${encodeURIComponent(token)}`} label={instance.loginLabel} />}
    </Frame>
  )
}
