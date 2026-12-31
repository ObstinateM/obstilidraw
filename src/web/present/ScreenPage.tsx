import { getRouteApi } from "@tanstack/react-router"
import { useEffect, useEffectEvent, useMemo, useState } from "react"
import { t } from "../i18n.ts"
import { useSession } from "../editor/session.ts"
import { useTitle } from "../pages/parts.tsx"
import { Button, Empty } from "../ui.tsx"
import { slideAt, slidesOf } from "./deck.ts"
import { useLive } from "./FollowPage.tsx"
import { Open, type Opened, useScene } from "./Open.tsx"
import { useAwake } from "./screen.ts"
import { Slide, useShow } from "./Slide.tsx"
import { useWire } from "./wire.ts"

const route = getRouteApi("/signed-in/d/$id/screen")

/** The slide and nothing else, to share in a video call or to put on a projector. */
export const ScreenPage = () => {
  const { id } = route.useParams()
  return <div className="live" data-theme="dark"><Open key={id} id={id}>{(opened) => <Screen {...opened} />}</Open></div>
}

const IDLE = 2_000
/** True for a moment after each move of the mouse. */
const useStirred = () => {
  const [stirred, setStirred] = useState(true)
  useEffect(() => {
    let timer = setTimeout(() => setStirred(false), IDLE)
    const stir = () => {
      setStirred(true)
      clearTimeout(timer)
      timer = setTimeout(() => setStirred(false), IDLE)
    }
    window.addEventListener("pointermove", stir)
    return () => {
      clearTimeout(timer)
      window.removeEventListener("pointermove", stir)
    }
  }, [])
  return stirred
}

const fill = () => void (document.fullscreenElement === null ? document.documentElement.requestFullscreen() : document.exitFullscreen()).catch(() => {})
const useFull = () => {
  const [full, setFull] = useState(document.fullscreenElement !== null)
  useEffect(() => {
    const change = () => setFull(document.fullscreenElement !== null)
    document.addEventListener("fullscreenchange", change)
    return () => document.removeEventListener("fullscreenchange", change)
  }, [])
  return full
}

/** It joins the room without following, so it does not count in the audience. */
const Screen = ({ drawing, session }: Opened) => {
  const { status } = useSession(session)
  const { ended, live, shown } = useLive(session)
  const scene = useScene(session)
  const show = useShow(scene)
  const slides = useMemo(() => slidesOf(drawing.deck, scene.elements), [drawing.deck, scene.elements])
  const stirred = useStirred()
  const full = useFull()
  useAwake(shown !== null)
  // The name people look for in the list of windows of their call.
  useTitle(drawing.title)

  const send = useWire(drawing.id, (word) => {
    if (word === "end") window.close()
  })
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.key === "Escape" || e.key === "Tab") return
    if (e.target instanceof Element && e.target.closest("button") !== null && (e.key === " " || e.key === "Enter")) return
    e.preventDefault()
    if (e.key.toLowerCase() === "f") fill()
    // The page of the presenter leads: this one only passes the keys on.
    else send({ key: e.key })
  })
  useEffect(() => {
    const listen = (e: KeyboardEvent) => onKey(e)
    window.addEventListener("keydown", listen)
    return () => window.removeEventListener("keydown", listen)
  }, [])

  if (status === "denied") return <Empty title={t("This drawing is no longer open to you")} />
  if (shown === null) {
    return (
      <Empty title={ended ? t("The presentation is over") : t("The presentation has not started yet")}>
        <p>{ended ? t("If it starts again, it will show here by itself.") : t("Keep this page open: it will show by itself.")}</p>
      </Empty>
    )
  }
  return (
    <main className={`screen ${stirred ? "" : "idle"}`} onDoubleClick={fill}>
      <Slide slide={slideAt(slides, shown.slide, shown.view)!} show={show} animate={drawing.deck.animate} dot={live?.pointer ?? null} />
      {!full && document.fullscreenEnabled && <Button icon="frame" aria-keyshortcuts="F" onClick={fill}>{t("Full screen")}</Button>}
    </main>
  )
}
