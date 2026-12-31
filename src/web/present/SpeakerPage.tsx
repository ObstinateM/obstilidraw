import { getRouteApi, useNavigate } from "@tanstack/react-router"
import { type ReactNode, useEffect, useEffectEvent, useMemo, useRef, useState } from "react"
import { allows, type Drawing } from "../../shared/Domain.ts"
import type { Live } from "../../shared/Protocol.ts"
import { type Session, useSession } from "../editor/session.ts"
import { plural } from "../format.ts"
import { Icon } from "../icons.tsx"
import { useTitle } from "../pages/parts.tsx"
import { Avatars, Button, copyText, Empty, LinkButton, Loading, useSay } from "../ui.tsx"
import { type SlideView, slidesOf } from "./deck.ts"
import { Open, type Opened, useScene } from "./Open.tsx"
import { followAddress, usePublicLink } from "./PublicAccess.tsx"
import { useAwake } from "./screen.ts"
import { type Show, Slide, useShow } from "./Slide.tsx"

const route = getRouteApi("/signed-in/d/$id/direct")

export const SpeakerPage = () => {
  const { id } = route.useParams()
  return (
    <div className="live" data-theme="dark">
      <Open key={id} id={id}>
        {({ drawing, session }) =>
          allows(drawing.access, "edit")
            ? <Speaker drawing={drawing} session={session} />
            : (
              <Aside drawing={drawing} title="Vos droits sur ce dessin ne permettent pas de le présenter">
                <LinkButton to="/d/$id/suivre" params={{ id }} kind="primary">Suivre la présentation</LinkButton>
              </Aside>
            )}
      </Open>
    </div>
  )
}

const Aside = ({ children, drawing, title }: { readonly drawing: Drawing; readonly title: string; readonly children?: ReactNode }) => (
  <Empty title={title}>
    <div className="row wrap">
      {children}
      <LinkButton to="/d/$id/presenter" params={{ id: drawing.id }}>Retour à la préparation</LinkButton>
    </div>
  </Empty>
)

/** How long the room may still hold our own previous connection after the page was reloaded. */
const GHOST = 5_000

/**
 * Takes the floor and keeps it. The room frees it when the connection drops, so
 * it is taken again at each return, unless somebody else has it by then.
 */
const useFloor = (session: Session, slides: number) => {
  const { live, status, you } = useSession(session)
  const joined = status === "saved" || status === "saving"
  const [will, setWill] = useState<"asking" | "mine" | "no">("asking")
  const [since, setSince] = useState<number | null>(null)
  const mine = live !== null && live.presenter.id === you?.id
  const presenting = joined && mine
  const other = live !== null && !mine ? live.presenter : null
  const myself = other !== null && other.userId === you?.userId

  const start = useEffectEvent(() => session.send({ _tag: "LiveStart", slides }))
  const free = joined && live === null
  const taken = joined && other !== null
  useEffect(() => {
    if (free && will !== "no") start()
  }, [free, will])
  const startedAt = presenting ? live.startedAt : null
  useEffect(() => {
    if (startedAt === null) return
    setWill("mine")
    setSince((first) => first ?? startedAt)
  }, [startedAt])
  useEffect(() => {
    if (!taken) return
    if (!myself) return setWill("no")
    if (will !== "asking") return
    const timer = setTimeout(() => setWill("no"), GHOST)
    return () => clearTimeout(timer)
  }, [taken, myself, will])

  return {
    live, presenting, since, startedAt,
    lost: will === "mine" && !presenting,
    blocked: will === "no" || (will === "asking" && other !== null) ? { by: other, myself } : null,
    denied: status === "denied",
    take: () => {
      setSince(null)
      setWill("asking")
    },
    leave: () => {
      setWill("no")
      session.send({ _tag: "LiveStop" })
    }
  }
}

const POINTER_EVERY = 50
/** Sends the place of the pointer, at most every 50 ms, the last one always included. */
const usePointer = (session: Session, on: boolean) => {
  const [dot, setDot] = useState<Live["pointer"]>(null)
  const next = useRef<Live["pointer"]>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const send = () => {
    timer.current = undefined
    session.send({ _tag: "LivePointer", pointer: next.current })
  }
  const point = (at: Live["pointer"]) => {
    setDot(at)
    next.current = at
    timer.current ??= setTimeout(send, POINTER_EVERY)
  }
  const hide = useEffectEvent(() => {
    if (next.current !== null) point(null)
  })
  useEffect(() => {
    if (!on) hide()
  }, [on])
  useEffect(() => () => clearTimeout(timer.current), [])
  return { dot, point }
}

const Timer = ({ since }: { readonly since: number | null }) => {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = since === null ? 0 : Math.max(0, Math.floor((now - since) / 1000))
  const two = (n: number) => String(n).padStart(2, "0")
  const hours = Math.floor(seconds / 3600)
  return (
    <span className="live-timer" role="timer" aria-label="Durée de la présentation">
      {hours > 0 ? `${hours}:` : ""}{two(Math.floor(seconds / 60) % 60)}:{two(seconds % 60)}
    </span>
  )
}

const Speaker = ({ drawing, session }: Opened) => {
  const { id } = drawing
  const scene = useScene(session)
  const show = useShow(scene)
  const slides = useMemo(() => slidesOf(drawing.deck, scene.elements), [drawing.deck, scene.elements])
  const floor = useFloor(session, slides.length)
  const [at, setAt] = useState({ id: slides[0]!.id, index: 0 })
  const [pointing, setPointing] = useState(false)
  const pointer = usePointer(session, pointing)
  const navigate = useNavigate()
  const say = useSay()
  const { link, open } = usePublicLink(id, true)
  useAwake(floor.presenting)
  useTitle(`En direct : ${drawing.title}`)

  // The slide stays the same when others sort or add frames. When its own frame goes, its neighbour takes over.
  const found = slides.findIndex((s) => s.id === at.id)
  const index = found >= 0 ? found : Math.min(at.index, slides.length - 1)
  const slide = slides[index]!
  const go = (to: number) => {
    const target = slides[Math.max(0, Math.min(slides.length - 1, to))]!
    setAt({ id: target.id, index: slides.indexOf(target) })
  }

  const { height, width, x, y } = slide.box
  useEffect(() => {
    if (floor.startedAt !== null) session.send({ _tag: "LiveSlide", slide: index, title: slide.title.slice(0, 200), view: { x, y, width, height } })
  }, [session, floor.startedAt, index, slide.title, x, y, width, height])

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    // Space on a button presses that button.
    if (e.key === " " && e.target instanceof Element && e.target.closest("button, a") !== null) return
    const act = {
      ArrowRight: () => go(index + 1), ArrowDown: () => go(index + 1), PageDown: () => go(index + 1), " ": () => go(index + 1),
      ArrowLeft: () => go(index - 1), ArrowUp: () => go(index - 1), PageUp: () => go(index - 1),
      Home: () => go(0), End: () => go(slides.length - 1),
      p: () => setPointing(!pointing), P: () => setPointing(!pointing)
    }[e.key]
    if (act === undefined) return
    e.preventDefault()
    act()
  })
  const active = floor.blocked === null
  useEffect(() => {
    if (!active) return
    const listen = (e: KeyboardEvent) => onKey(e)
    window.addEventListener("keydown", listen)
    return () => window.removeEventListener("keydown", listen)
  }, [active])

  if (floor.denied) return <Empty title="Ce dessin ne vous est plus ouvert" />
  if (floor.blocked !== null) {
    const { by, myself } = floor.blocked
    if (by === null) {
      return (
        <Aside drawing={drawing} title="Personne ne présente ce dessin en ce moment">
          <Button kind="primary" icon="play" onClick={floor.take}>Lancer en direct</Button>
        </Aside>
      )
    }
    return (
      <Aside drawing={drawing} title={myself ? "Vous présentez déjà ce dessin dans un autre onglet" : `${by.name} présente déjà ce dessin`}>
        <LinkButton to="/d/$id/suivre" params={{ id }} kind="primary">Suivre la présentation</LinkButton>
      </Aside>
    )
  }
  if (!floor.presenting && !floor.lost) return <Loading wide />

  const copy = async () => {
    try {
      await copyText(open && link !== null ? followAddress(link) : `${location.origin}/d/${id}/suivre`)
      if (!open) say("Lien copié. Seules les personnes qui ont accès au dessin pourront suivre.")
      else if (link?.hasPassword === true) say("Lien copié. Pensez à donner aussi le mot de passe.")
      else say("Lien copié : il s'ouvre sans compte")
    } catch {
      say.error(new Error("Le navigateur a refusé la copie."))
    }
  }
  const next = slides[index + 1]
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: not a control, it only stops a click from taking the keyboard away from the slides
    <div className="speaker" onMouseDown={(e) => e.preventDefault()}>
      <header>
        <h1 className="clip">{drawing.title}</h1>
        <Timer since={floor.since} />
        <Button icon="select" aria-pressed={pointing} aria-keyshortcuts="P" className={pointing ? "on" : ""} onClick={() => setPointing(!pointing)}>Pointeur</Button>
        <Button icon="link" onClick={() => void copy()}>Copier le lien</Button>
        <Button
          kind="danger"
          icon="close"
          onClick={() => {
            floor.leave()
            void navigate({ to: "/d/$id/presenter", params: { id } })
          }}
        >
          Terminer
        </Button>
      </header>
      {floor.lost && (
        <p className="offline" role="alert"><Icon name="offline" />Connexion perdue. La présentation reprendra d'elle-même sur cette diapositive.</p>
      )}
      <main>
        <section className="speaker-slide" aria-label="Diapositive en cours">
          <Slide slide={slide} show={show} dot={pointer.dot} {...(pointing ? { onPoint: pointer.point } : {})} />
          <div className="speaker-nav">
            <Button icon="back" disabled={index === 0} onClick={() => go(index - 1)}>Précédente</Button>
            <strong aria-live="polite">{index + 1} sur {slides.length}</strong>
            <Button kind="primary" icon="next" disabled={next === undefined} onClick={() => go(index + 1)}>Suivante</Button>
          </div>
        </section>
        <section className="speaker-side" aria-label="Pour vous seulement">
          <Next slide={next} show={show} />
          <div>
            <h2>Notes</h2>
            {slide.notes.trim() === "" ? <p className="muted">Pas de note pour cette diapositive.</p> : <p className="speaker-notes">{slide.notes}</p>}
          </div>
          <Audience live={floor.live} />
        </section>
      </main>
    </div>
  )
}

const Next = ({ show, slide }: { readonly slide: SlideView | undefined; readonly show: Show }) =>
  slide === undefined
    ? <h2>Dernière diapositive</h2>
    : (
      <div>
        <h2>Ensuite : {slide.title}</h2>
        <div className="speaker-next"><Slide slide={slide} show={show} /></div>
      </div>
    )

const Audience = ({ live }: { readonly live: Live | null }) => {
  const followers = live?.followers ?? []
  const guests = followers.filter((p) => p.userId === null)
  // One person with two tabs open is still one person.
  const members = Array.from(new Map(followers.flatMap((p) => (p.userId === null ? [] : [[p.userId, p] as const]))).values())
  const count = members.length + guests.length
  return (
    <div>
      <h2>{count === 0 ? "Personne ne suit pour l'instant" : plural(count, "personne suit", "personnes suivent")}</h2>
      {count > 0 && (
        <div className="speaker-people">
          {members.length > 0 && <Avatars people={members} size={34} />}
          {guests.length > 0 && <span className="muted">{members.length > 0 ? "et " : ""}{plural(guests.length, "invité")}</span>}
        </div>
      )}
      <div role="status">
        {(live?.hands ?? []).map((p) => (
          <p key={p.id} className="speaker-hand"><Icon name="hand2" />{p.name} demande la parole</p>
        ))}
      </div>
    </div>
  )
}
