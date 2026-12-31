import { useQuery } from "@tanstack/react-query"
import { getRouteApi } from "@tanstack/react-router"
import { lazy, type ReactNode, Suspense, useState } from "react"
import { api, ApiError, raw, run, setLink } from "../api.ts"
import { Mark } from "../icons.tsx"
import { me } from "../queries.ts"
import { Button, Empty, Field, LinkButton, Loading, Notice } from "../ui.tsx"
import { Editor } from "./Editor.tsx"
import type { Opened } from "./EditorPage.tsx"

const Follow = lazy(() => import("../present/FollowPage.tsx").then((m) => ({ default: m.Follow })))
const NAME = "obstilidraw:guest"

const Password = ({ onOpen, token }: { readonly token: string; readonly onOpen: () => Promise<unknown> }) => {
  const [password, setPassword] = useState("")
  const [problem, setProblem] = useState("")
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="gate"
      onSubmit={async (e) => {
        e.preventDefault()
        setBusy(true)
        setProblem("")
        try {
          await raw(`/auth/links/${encodeURIComponent(token)}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ password })
          })
          await onOpen()
        } catch (error) {
          setProblem((error as Error).message)
          setBusy(false)
        }
      }}
    >
      <Mark size={48} />
      <h1 className="hand">Ce dessin est protégé</h1>
      <p className="muted">La personne qui vous a envoyé le lien connaît le mot de passe.</p>
      <Field label="Mot de passe" type="password" autoFocus required value={password} onChange={(e) => setPassword(e.target.value)} />
      <Button type="submit" kind="primary" className="big" busy={busy}>Ouvrir le dessin</Button>
      {problem !== "" && <Notice tone="bad">{problem}</Notice>}
    </form>
  )
}

const GuestName = ({ onDone }: { readonly onDone: (name: string) => void }) => {
  const [name, setName] = useState("")
  return (
    <form
      className="gate"
      onSubmit={(e) => {
        e.preventDefault()
        if (name.trim() !== "") onDone(name.trim())
      }}
    >
      <Mark size={48} />
      <h1 className="hand">Comment vous appeler ?</h1>
      <p className="muted">Votre nom s'affiche à côté de votre curseur et de vos commentaires.</p>
      <Field label="Votre nom" autoFocus required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      <Button type="submit" kind="primary" className="big">Continuer</Button>
    </form>
  )
}

interface Entered {
  readonly drawingId: string
  readonly guestName: string | null
}
/** Common to every page behind a share link: the link itself, its password, and a name for guests who take part. */
const Gate = ({ children, quiet = false, token }: { readonly token: string; readonly quiet?: boolean; readonly children: (entered: Entered) => ReactNode }) => {
  setLink(token)
  const link = useQuery({ queryKey: ["open-link", token], queryFn: () => run(api.sharing.openLink({ params: { token } })), staleTime: Infinity, retry: false })
  const who = useQuery(me)
  const [name, setName] = useState(() => localStorage.getItem(NAME))
  if (link.isPending || who.isPending) return <Loading wide />
  if (link.isError) {
    const gone = link.error instanceof ApiError && link.error.kind === "NotFound"
    return (
      <Empty title={link.error.message}>
        {gone ? <p>Demandez une nouvelle adresse à la personne qui vous l'a envoyée.</p> : <Button onClick={() => void link.refetch()}>Réessayer</Button>}
      </Empty>
    )
  }
  if (link.data.locked || link.data.drawingId === null) return <Password token={token} onOpen={() => link.refetch()} />
  const guest = who.data?.user == null
  const takesPart = link.data.access !== "read" || link.data.guestComments
  if (guest && takesPart && !quiet && name === null) {
    return (
      <GuestName
        onDone={(n) => {
          localStorage.setItem(NAME, n)
          setName(n)
        }}
      />
    )
  }
  return children({ drawingId: link.data.drawingId, guestName: guest ? name ?? "Visiteur" : null })
}

const Board = ({ drawingId, fil, guestName, mode, panneau }: Entered & { readonly mode: "link" | "embed"; readonly panneau?: string | undefined; readonly fil?: string | undefined }) => {
  const user = useQuery(me).data?.user ?? null
  const opened = useQuery({
    queryKey: ["open", drawingId, "link"],
    queryFn: async (): Promise<Opened> => ({ drawing: await run(api.drawings.get({ params: { id: drawingId } })), pending: [], isNew: false }),
    gcTime: 0,
    staleTime: Infinity,
    retry: false
  })
  if (opened.isPending) return <Loading wide />
  if (opened.isError) return <Empty title={opened.error.message} />
  return <Editor opened={opened.data} user={user} mode={mode} guestName={guestName} startPanel={panneau} thread={fil} />
}

const link = getRouteApi("/l/$token")
export const LinkPage = () => {
  const { token } = link.useParams()
  const search = link.useSearch()
  return <Gate key={token} token={token}>{(entered) => <Board {...entered} {...search} mode="link" />}</Gate>
}

const follow = getRouteApi("/l/$token/suivre")
export const LinkFollowPage = () => {
  const { token } = follow.useParams()
  return (
    <Gate key={token} token={token}>
      {({ drawingId, guestName }) => (
        <Suspense fallback={<Loading wide />}>
          <Follow
            id={drawingId}
            guestName={guestName}
            exit={<LinkButton to="/l/$token" params={{ token }} search={{ panneau: undefined, fil: undefined }}>Voir le dessin</LinkButton>}
          />
        </Suspense>
      )}
    </Gate>
  )
}

const embed = getRouteApi("/e/$token")
export const EmbedPage = () => {
  const { token } = embed.useParams()
  return (
    <Gate key={token} token={token} quiet>
      {(entered) => (
        <>
          <Board {...entered} mode="embed" />
          <a className="embed-link" href={`/l/${token}`} target="_blank" rel="noreferrer"><Mark size={18} />Ouvrir dans Obstilidraw</a>
        </>
      )}
    </Gate>
  )
}
