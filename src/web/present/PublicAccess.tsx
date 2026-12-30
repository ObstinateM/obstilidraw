import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import type { ShareLink } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { client } from "../queries.ts"
import { Ask, Button, copyText, Toggle, useSay } from "../ui.tsx"

/** The share link of the drawing, for the people who may see it. An expired one opens nothing. */
export const usePublicLink = (id: string, enabled: boolean) => {
  const query = useQuery({ queryKey: ["link", id], queryFn: () => run(api.sharing.link({ params: { id } })), enabled })
  const link = query.data ?? null
  return { link, open: link !== null && (link.expiresAt === null || link.expiresAt.getTime() > Date.now()), known: query.isSuccess }
}

export const followAddress = (link: ShareLink) => `${location.origin}/l/${link.token}/suivre`

/** Same link as in the share window of the drawing: there is only one. */
export const PublicAccess = ({ id }: { readonly id: string }) => {
  const { known, link, open } = usePublicLink(id, true)
  const [busy, setBusy] = useState(false)
  const [closing, setClosing] = useState(false)
  const say = useSay()
  const start = async () => {
    setBusy(true)
    try {
      client.setQueryData(["link", id], await run(api.sharing.setLink({
        params: { id },
        payload: { access: link?.access ?? "comment", guestComments: link?.guestComments ?? true, expiresAt: null }
      })))
    } catch (error) {
      say.error(error)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Toggle
        label="Accès par lien sans compte"
        checked={open}
        disabled={!known || busy}
        onToggle={(on) => {
          if (on) void start()
          else setClosing(true)
        }}
      />
      {open && link !== null && (
        <div className="prepare-link">
          <span className="clip muted small">{followAddress(link).replace(/^https?:\/\//, "")}</span>
          <Button
            kind="ghost"
            icon="copy"
            aria-label="Copier le lien"
            onClick={() => copyText(followAddress(link)).then(
              () => say(link.hasPassword ? "Lien copié. Pensez à donner aussi le mot de passe." : "Lien copié"),
              say.error
            )}
          />
        </div>
      )}
      {closing && (
        <Ask
          title="Révoquer le lien public ?"
          text="C'est aussi le lien de partage du dessin. Les personnes sans compte ne pourront plus ouvrir ni la présentation ni le dessin, et un nouveau lien aura une autre adresse."
          action="Révoquer le lien"
          danger
          onClose={() => setClosing(false)}
          onDone={async () => {
            await run(api.sharing.revokeLink({ params: { id } }))
            client.setQueryData(["link", id], null)
          }}
        />
      )}
    </>
  )
}
