import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import type { ShareLink } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { t } from "../i18n.ts"
import { client } from "../queries.ts"
import { Ask, Button, copyText, Toggle, useSay } from "../ui.tsx"

/** The share link of the drawing, for the people who may see it. An expired one opens nothing. */
export const usePublicLink = (id: string, enabled: boolean) => {
  const query = useQuery({ queryKey: ["link", id], queryFn: () => run(api.sharing.link({ params: { id } })), enabled })
  const link = query.data ?? null
  return { link, open: link !== null && (link.expiresAt === null || link.expiresAt.getTime() > Date.now()), known: query.isSuccess }
}

export const followAddress = (link: ShareLink) => `${location.origin}/l/${link.token}/follow`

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
        label={t("Access by link without an account")}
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
            aria-label={t("Copy the link")}
            onClick={() => copyText(followAddress(link)).then(
              () => say(link.hasPassword ? t("Link copied. Remember to give the password too.") : t("Link copied")),
              say.error
            )}
          />
        </div>
      )}
      {closing && (
        <Ask
          title={t("Revoke the public link?")}
          text={t("It is also the share link of the drawing. People without an account will no longer open the presentation or the drawing, and a new link will have another address.")}
          action={t("Revoke the link")}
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
