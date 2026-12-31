import { useQuery } from "@tanstack/react-query"
import { getRouteApi } from "@tanstack/react-router"
import { type ReactNode, useEffect, useMemo, useState } from "react"
import { allows, type Drawing } from "../../shared/Domain.ts"
import type { Live } from "../../shared/Protocol.ts"
import { api, currentLink, run } from "../api.ts"
import { quoted, t } from "../i18n.ts"
import { type Session, useSession } from "../editor/session.ts"
import { useTitle } from "../pages/parts.tsx"
import { me } from "../queries.ts"
import { Avatar, Button, Empty, LinkButton, useSay } from "../ui.tsx"
import { slideAt, type SlideView, slidesOf } from "./deck.ts"
import { Open, type Opened, useScene } from "./Open.tsx"
import { useAwake } from "./screen.ts"
import { Slide, useShow } from "./Slide.tsx"

const route = getRouteApi("/signed-in/d/$id/follow")

export const FollowPage = () => {
  const { id } = route.useParams()
  return <Follow id={id} guestName={null} exit={<LinkButton to="/d/$id" params={{ id }}>{t("See the drawing")}</LinkButton>} />
}

/** `exit` leads back to the drawing. */
export const Follow = ({ exit, guestName, id }: { readonly id: string; readonly guestName: string | null; readonly exit: ReactNode }) => (
  <div className="live" data-theme="dark">
    <Open key={id} id={id} guestName={guestName}>
      {(opened) => <Audience {...opened} guestName={guestName} exit={exit} />}
    </Open>
  </div>
)

const PATIENCE = 4_000

/**
 * The presentation to show. When it stops, the last slide stays up for a
 * moment: a presenter who lost the connection comes back within seconds.
 */
export const useLive = (session: Session) => {
  const { live, status } = useSession(session)
  const joined = status === "saved" || status === "saving"
  const [last, setLast] = useState<Live | null>(null)
  const [over, setOver] = useState(false)
  const silent = joined && live === null
  useEffect(() => {
    if (live === null) return
    setLast({ ...live, pointer: null })
    setOver(false)
  }, [live])
  useEffect(() => {
    if (!silent) return
    const timer = setTimeout(() => setOver(true), PATIENCE)
    return () => clearTimeout(timer)
  }, [silent])
  return { live, joined, shown: live ?? (over ? null : last), ended: over && last !== null }
}

/** Says that this person follows, and says it again each time the presentation or the connection starts anew. */
const useFollowing = (session: Session, joined: boolean, live: Live | null) => {
  const { you } = useSession(session)
  const [hand, setHand] = useState(false)
  const key = joined && live !== null ? `${you?.id} ${live.presenter.id} ${live.startedAt}` : null
  const [followed, setFollowed] = useState<string | null>(null)
  useEffect(() => {
    if (key === null) return
    session.send({ _tag: "LiveFollow", following: true })
    setFollowed(key)
  }, [session, key])
  useEffect(() => {
    if (followed !== null && followed === key) session.send({ _tag: "LiveHand", up: hand })
  }, [session, followed, key, hand])
  return [hand, setHand] as const
}

/** Guests may comment only when the link says so. */
const useMayComment = (drawing: Drawing) => {
  const token = currentLink()
  const who = useQuery(me)
  const guest = who.data?.user == null
  const link = useQuery({
    queryKey: ["open-link", token],
    queryFn: () => run(api.sharing.openLink({ params: { token: token! } })),
    enabled: token !== null && guest,
    staleTime: Infinity
  })
  return who.isSuccess && allows(drawing.access, "comment") && (!guest || link.data?.guestComments === true)
}

const Audience = ({ drawing, exit, guestName, session }: Opened & { readonly guestName: string | null; readonly exit: ReactNode }) => {
  const { status } = useSession(session)
  const { ended, joined, live, shown } = useLive(session)
  const [hand, setHand] = useFollowing(session, joined, live)
  const scene = useScene(session)
  const show = useShow(scene)
  const slides = useMemo(() => slidesOf(drawing.deck, scene.elements), [drawing.deck, scene.elements])
  const [own, setOwn] = useState<string | null>(null)
  const [writing, setWriting] = useState(false)
  const mayComment = useMayComment(drawing)
  const running = shown !== null
  useAwake(running)
  useTitle(t("Follow {title}", { title: drawing.title }))
  useEffect(() => {
    if (running) return
    setHand(false)
    setOwn(null)
    setWriting(false)
  }, [running, setHand])

  if (status === "denied") return <Empty title={t("This drawing is no longer open to you")} />
  if (shown === null) {
    return (
      <Empty title={ended ? t("The presentation is over") : t("The presentation has not started yet")}>
        <p>{ended ? t("If it starts again, it will show here by itself.") : t("Keep this page open: it will show by itself.")}</p>
        {exit}
      </Empty>
    )
  }

  const presented = slideAt(slides, shown.slide, shown.view)!
  const free = !drawing.deck.followView
  const slide = (free ? slides.find((s) => s.id === own) : undefined) ?? presented
  const index = slides.indexOf(slide)
  const browse = (step: number) => {
    const target = slides[index + step]
    if (target !== undefined) setOwn(target.id === presented.id ? null : target.id)
  }
  return (
    <div className="follow">
      <header>
        <Avatar person={shown.presenter} size={36} />
        <h1>
          <span className="clip">{t("{name} is presenting", { name: shown.presenter.name })}</span>
          <span className="clip follow-title">{drawing.title}</span>
        </h1>
        {exit}
      </header>
      <main>
        <div className="stage">
          <Slide slide={slide} show={show} animate={drawing.deck.animate} dot={slide === presented ? live?.pointer ?? null : null} />
        </div>
        <div className="follow-caption">
          {free && <Button kind="ghost" icon="back" aria-label={t("Previous slide")} disabled={index === 0} onClick={() => browse(-1)} />}
          <p role="status">{t("{n} of {total}: {title}", { n: index + 1, total: slides.length, title: slide.title })}</p>
          {free && <Button kind="ghost" icon="next" aria-label={t("Next slide")} disabled={index === slides.length - 1} onClick={() => browse(1)} />}
        </div>
        {slide !== presented && <Button onClick={() => setOwn(null)}>{t("Back to the slide being presented")}</Button>}
        {live === null && <p className="muted small follow-wait" role="status">{t("Reconnecting")}</p>}
      </main>
      <footer>
        {writing
          ? <Remark drawing={drawing} slide={slide} guestName={guestName} onDone={() => setWriting(false)} />
          : (
            <>
              <Button kind={hand ? "soft" : "primary"} icon="hand2" className="big" aria-pressed={hand} onClick={() => setHand(!hand)}>
                {hand ? t("Lower my hand") : t("Ask to speak")}
              </Button>
              {mayComment && <Button icon="chat" className="big" onClick={() => setWriting(true)}>{t("Leave a comment")}</Button>}
            </>
          )}
      </footer>
    </div>
  )
}

/** Opens a thread in the middle of the slide on screen. */
const Remark = ({ drawing, guestName, onDone, slide }: {
  readonly drawing: Drawing
  readonly slide: SlideView
  readonly guestName: string | null
  readonly onDone: () => void
}) => {
  const say = useSay()
  const [body, setBody] = useState("")
  const [busy, setBusy] = useState(false)
  // The remark is about the slide where it was started, even if the presenter moves on meanwhile.
  const [about] = useState(slide)
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault()
        if (body.trim() === "") return
        setBusy(true)
        try {
          const { height, width, x, y } = about.box
          await run(api.comments.open({
            params: { id: drawing.id },
            payload: {
              x: x + width / 2, y: y + height / 2, elementId: null, body: body.trim(), mentions: [],
              ...(guestName === null ? {} : { guestName })
            }
          }))
          say(t("Comment sent"))
          onDone()
        } catch (error) {
          say.error(error)
          setBusy(false)
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onDone()
      }}
    >
      <label>
        {t("Comment on {title}", { title: quoted(about.title) })}
        {/* biome-ignore lint/a11y/noAutofocus: the field appears because the person has just asked to write */}
        <textarea className="input" rows={3} maxLength={5000} autoFocus value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      <div className="row">
        <Button type="submit" kind="primary" className="big" busy={busy} disabled={body.trim() === ""}>{t("Send")}</Button>
        <Button className="big" onClick={onDone}>{t("Cancel")}</Button>
      </div>
    </form>
  )
}
