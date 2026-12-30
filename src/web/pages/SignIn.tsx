import { useQuery } from "@tanstack/react-query"
import { getRouteApi, useRouter } from "@tanstack/react-router"
import { type ReactNode, useEffect } from "react"
import type { Role } from "../../shared/Domain.ts"
import { api, ApiError, run } from "../api.ts"
import { date, plural } from "../format.ts"
import { Icon, Mark } from "../icons.tsx"
import { me } from "../queries.ts"
import { Loading } from "../ui.tsx"
import { useTitle } from "./parts.tsx"
import "./pages.css"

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
  return (
    <Frame foot={instance && `Instance ${instance.name}`}>
      <h1>Dessinez à plusieurs, chez vous.</h1>
      {refus !== undefined && (
        <p className="refusal" role="alert">{REFUSALS[refus] ?? "La connexion n'a pas abouti. Recommencez."}</p>
      )}
      {instance === undefined && <p className="refusal" role="alert">{known.error?.message ?? "Le serveur est injoignable."}</p>}
      <Continue href={`/auth/login?to=${encodeURIComponent(path)}`} label={instance?.loginLabel ?? "Continuer"} />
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
        <Continue href="/auth/login?to=/" label={instance?.loginLabel ?? "Continuer"} />
      </Frame>
    )
  }
  const { drawings, expiresAt, from, role, target } = invite.data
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
      <Continue href={`/auth/login?invite=${encodeURIComponent(token)}`} label={instance?.loginLabel ?? "Continuer"} />
    </Frame>
  )
}
