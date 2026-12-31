import { useEffect, useRef, useState } from "react"
import { widthInSight } from "./excalidraw.ts"
import type { Person } from "../../shared/Domain.ts"
import { plural, rich, t } from "../i18n.ts"
import { Icon } from "../icons.tsx"
import { Avatar, Button, tip, useSay } from "../ui.tsx"
import type { ExcalidrawImperativeAPI } from "./excalidraw.ts"
import type { Session, SessionState } from "./session.ts"

/** Other people on the drawing, each of them once however many tabs they have. */
export const crowdOf = (peers: SessionState["peers"], you: SessionState["you"]): ReadonlyArray<Person> => {
  const me = peers.find((p) => p.id === you?.id)
  const key = (p: { readonly id: string; readonly userId: string | null }) => p.userId ?? p.id
  const others = peers.filter((p) => p.id !== you?.id && (me === undefined || key(p) !== key(me)))
  return Array.from(new Map(others.map((p) => [key(p), { id: key(p), name: p.name, color: p.color }])).values())
}

/** Long enough for a connection that drops and comes back to go unnoticed. */
const SETTLED = 1500

/** Says who arrives and who leaves, but not who was already there on opening. */
export const useArrivals = (crowd: ReadonlyArray<Person>, connected: boolean) => {
  const say = useSay()
  const known = useRef<ReadonlyMap<string, string> | null>(null)
  useEffect(() => {
    if (!connected) return
    if (known.current === null) {
      known.current = new Map(crowd.map((p) => [p.id, p.name]))
      return
    }
    const timer = setTimeout(() => {
      const now = new Map(crowd.map((p) => [p.id, p.name]))
      const before = known.current ?? now
      known.current = now
      const came = Array.from(now).filter(([id]) => !before.has(id)).map(([, name]) => name)
      const left = Array.from(before).filter(([id]) => !now.has(id)).map(([, name]) => name)
      if (came.length > 0) say(plural(came.length, "{names} has joined", "{names} have joined", { names: came.join(", ") }))
      if (left.length > 0) say(plural(left.length, "{names} has left the drawing", "{names} have left the drawing", { names: left.join(", ") }))
    }, SETTLED)
    return () => clearTimeout(timer)
  }, [crowd, connected, say])
}

/** Keeps the pointer of somebody in sight until this person takes the drawing in hand again. */
export const useFollow = (api: ExcalidrawImperativeAPI | null, session: Session, crowd: ReadonlyArray<Person>) => {
  const [followed, setFollowed] = useState<string | null>(null)
  const person = crowd.find((p) => p.id === followed) ?? null
  useEffect(() => {
    if (api === null || followed === null) return
    let frame = 0
    const look = () => {
      const peer = session.getState().peers.findLast((p) => (p.userId ?? p.id) === followed && session.pointers.get(p.id)?.pointer != null)
      const at = peer === undefined ? null : session.pointers.get(peer.id)?.pointer ?? null
      if (at === null) return
      const s = api.getAppState()
      const zoom = s.zoom.value
      const width = widthInSight(s)
      const x = (at.x + s.scrollX) * zoom / width
      const y = (at.y + s.scrollY) * zoom / s.height
      if (x > 0.2 && x < 0.8 && y > 0.2 && y < 0.8) return
      cancelAnimationFrame(frame)
      const to = { x: width / 2 / zoom - at.x, y: s.height / 2 / zoom - at.y }
      const started = performance.now()
      const length = matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 260
      const step = (now: number) => {
        const t = Math.min(1, Math.max(0, now - started) / length)
        const eased = 1 - (1 - t) ** 3
        api.updateScene({ appState: { scrollX: s.scrollX + (to.x - s.scrollX) * eased, scrollY: s.scrollY + (to.y - s.scrollY) * eased } })
        if (t < 1) frame = requestAnimationFrame(step)
      }
      frame = requestAnimationFrame(step)
    }
    look()
    const off = session.on({ pointers: look })
    const stop = (e: Event) => {
      if (e.target instanceof Element && e.target.closest("canvas") !== null) setFollowed(null)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFollowed(null)
    }
    window.addEventListener("pointerdown", stop, true)
    window.addEventListener("wheel", stop, true)
    window.addEventListener("keydown", key, true)
    return () => {
      off()
      cancelAnimationFrame(frame)
      window.removeEventListener("pointerdown", stop, true)
      window.removeEventListener("wheel", stop, true)
      window.removeEventListener("keydown", key, true)
    }
  }, [api, session, followed])
  return { person, toggle: (id: string) => setFollowed((now) => (now === id ? null : id)), stop: () => setFollowed(null) }
}
type Following = ReturnType<typeof useFollow>

export const Faces = ({ crowd, following, max = 4 }: { readonly crowd: ReadonlyArray<Person>; readonly following: Following; readonly max?: number }) => {
  const rest = crowd.slice(max)
  return crowd.length > 0 && (
    <span className="avatars">
      {crowd.slice(0, max).map((p) => {
        const on = following.person?.id === p.id
        return (
          <button
            key={p.id}
            type="button"
            className="face"
            aria-label={on ? t("Stop following {name}", { name: p.name }) : t("Follow {name}", { name: p.name })}
            aria-pressed={on}
            {...tip(p.name, on ? t("Click to stop following") : t("Click to follow their pointer"))}
            onClick={() => following.toggle(p.id)}
          >
            <Avatar person={p} live named />
          </button>
        )
      })}
      {rest.length > 0 && <span className="avatar more" style={{ width: 30, height: 30 }} {...tip(rest.map((p) => p.name).join(", "))}>+{rest.length}</span>}
    </span>
  )
}

/** The frame around the drawing, in the colour of the person followed. */
export const FollowFrame = ({ following }: { readonly following: Following }) =>
  following.person !== null && (
    <div className="follow-frame" style={{ color: following.person.color }}>
      <div className="floating" role="status">
        <Icon name="eye" />
        <span>{rich("You are following {name}", { name: <strong>{following.person.name}</strong> })}</span>
        <Button onClick={following.stop}>{t("Stop")}</Button>
      </div>
    </div>
  )
