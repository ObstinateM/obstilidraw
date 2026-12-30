import { Option, Schema } from "effect"
import { useSyncExternalStore } from "react"
import type { Element } from "../../shared/Domain.ts"
import { byIndex, mergeInto, wins } from "../../shared/elements.ts"
import { type ClientMessage, ClientMessageJson, type Live, type Peer, type ServerMessage, ServerMessageJson } from "../../shared/Protocol.ts"
import { urlOf } from "../api.ts"

const encode = Schema.encodeSync(ClientMessageJson)
const decode = Schema.decodeUnknownOption(ServerMessageJson)

export type Status =
  | "connecting"
  /** Nothing left to send. */
  | "saved"
  | "saving"
  /** No connection; edits wait on this device. */
  | "offline"
  /** The drawing was closed to this person. */
  | "denied"

export interface SessionState {
  readonly status: Status
  readonly you: Peer | null
  readonly canEdit: boolean
  readonly peers: ReadonlyArray<Peer>
  readonly live: Live | null
  readonly pending: number
}

export interface PeerPointer {
  readonly pointer: { readonly x: number; readonly y: number; readonly tool: "pointer" | "laser" } | null
  readonly button: "down" | "up"
  readonly selected: ReadonlyArray<string>
}

type Pointer = Extract<ServerMessage, { _tag: "Pointer" }>

export interface SessionEvents {
  /** Elements that changed elsewhere. `replace` means: this is the whole drawing now. */
  elements?: (elements: ReadonlyArray<Element>, replace: boolean) => void
  appState?: (appState: Readonly<Record<string, unknown>>) => void
  pointers?: () => void
  changed?: (what: "comments" | "title" | "deck" | "versions") => void
  /** Something worth keeping on the device changed. */
  keep?: () => void
}

const SEND_EVERY = 60
const SILENCE = 45_000

/**
 * One browser tab on one drawing: the WebSocket, the elements as last known by
 * everybody, and what this tab still has to send.
 *
 * An edit stays pending until the server says it is on disk, so neither a lost
 * connection nor a server that stops at the wrong moment loses anything.
 */
export class Session {
  readonly id: string
  readonly elements = new Map<string, Element>()
  readonly pointers = new Map<string, PeerPointer>()
  appState: Readonly<Record<string, unknown>>

  private readonly guestName: string | null
  private readonly events = new Set<SessionEvents>()
  private readonly watchers = new Set<() => void>()
  private readonly toSend = new Map<string, Element>()
  private readonly waiting = new Map<number, ReadonlyArray<Element>>()
  private readonly acknowledged = new Map<string, Element>()
  private state: SessionState = { status: "connecting", you: null, canEdit: false, peers: [], live: null, pending: 0 }
  private socket: WebSocket | null = null
  private joined = false
  private closed = false
  private seq = 0
  private tries = 0
  private heard = 0
  private sendTimer: ReturnType<typeof setTimeout> | undefined
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private readonly beat: ReturnType<typeof setInterval>

  constructor(options: {
    readonly id: string
    readonly elements: ReadonlyArray<Element>
    readonly appState: Readonly<Record<string, unknown>>
    readonly pending?: ReadonlyArray<string>
    readonly guestName?: string | null
  }) {
    this.id = options.id
    this.appState = options.appState
    this.guestName = options.guestName ?? null
    for (const e of options.elements) this.elements.set(e.id, e)
    for (const id of options.pending ?? []) {
      const e = this.elements.get(id)
      if (e !== undefined) this.toSend.set(id, e)
    }
    this.beat = setInterval(() => this.pulse(), 20_000)
    window.addEventListener("online", this.wake)
    window.addEventListener("offline", this.drop)
    document.addEventListener("visibilitychange", this.wake)
    this.update({ pending: this.pendingIds().length })
  }

  // State, for React

  readonly getState = () => this.state
  readonly subscribe = (f: () => void) => {
    this.watchers.add(f)
    return () => {
      this.watchers.delete(f)
    }
  }
  on(events: SessionEvents) {
    this.events.add(events)
    return () => {
      this.events.delete(events)
    }
  }
  private emit(f: (e: SessionEvents) => void) {
    for (const e of this.events) f(e)
  }
  private update(change: Partial<SessionState>) {
    this.state = { ...this.state, ...change }
    for (const f of this.watchers) f()
  }
  private settle() {
    const pending = this.pendingIds().length
    if (this.state.status === "denied") return
    this.update({ pending, status: !this.joined ? (this.tries > 0 || !navigator.onLine ? "offline" : "connecting") : pending > 0 ? "saving" : "saved" })
  }

  pendingIds(): ReadonlyArray<string> {
    const ids = new Set([...this.toSend.keys(), ...this.acknowledged.keys()])
    for (const batch of this.waiting.values()) for (const e of batch) ids.add(e.id)
    return Array.from(ids)
  }
  sorted(): ReadonlyArray<Element> {
    return Array.from(this.elements.values()).sort(byIndex)
  }

  // Local edits

  /**
   * Takes the scene as the editor shows it and sends what changed. Returns the
   * elements the editor shows in an older version than everybody else.
   */
  edit(scene: ReadonlyArray<Element>): ReadonlyArray<Element> {
    const behind: Array<Element> = []
    let touched = false
    for (const e of scene) {
      const known = this.elements.get(e.id)
      if (known !== undefined && known.version === e.version && known.versionNonce === e.versionNonce) continue
      if (known !== undefined && !wins(e, known)) {
        behind.push(known)
        continue
      }
      // The editor changes its elements in place: keep a copy, or the next comparison sees no difference.
      const copy = { ...e }
      this.elements.set(e.id, copy)
      this.toSend.set(e.id, copy)
      touched = true
    }
    if (touched) {
      this.settle()
      this.emit((x) => x.keep?.())
      this.sendTimer ??= setTimeout(() => this.push(), SEND_EVERY)
    }
    return behind
  }
  editAppState(appState: Readonly<Record<string, unknown>>) {
    this.appState = { ...this.appState, ...appState }
    this.emit((x) => x.keep?.())
    this.send({ _tag: "AppState", appState })
  }
  send(message: ClientMessage) {
    if (this.joined && this.socket?.readyState === WebSocket.OPEN) this.socket.send(encode(message))
  }
  private push() {
    this.sendTimer = undefined
    if (!this.joined || this.toSend.size === 0) return
    const elements = Array.from(this.toSend.values())
    this.toSend.clear()
    const seq = ++this.seq
    this.waiting.set(seq, elements)
    this.send({ _tag: "Update", seq, elements })
  }

  // Connection

  connect() {
    if (this.closed || this.socket !== null) return
    clearTimeout(this.retryTimer)
    const url = new URL(urlOf(`/drawings/${this.id}/live`, { name: this.guestName ?? undefined }), location.href)
    url.protocol = url.protocol.replace("http", "ws")
    const socket = new WebSocket(url)
    this.socket = socket
    this.heard = Date.now()
    socket.onopen = () => {
      const pending = new Set(this.pendingIds())
      this.toSend.clear()
      this.waiting.clear()
      this.acknowledged.clear()
      const elements = Array.from(this.elements.values()).filter((e) => pending.has(e.id))
      // Until the server confirms them, they count as sent under this number.
      if (elements.length > 0) this.waiting.set(0, elements)
      socket.send(encode({ _tag: "Join", elements }))
    }
    socket.onmessage = (event) => {
      this.heard = Date.now()
      const message = decode(event.data)
      if (Option.isSome(message)) this.receive(message.value)
    }
    socket.onclose = (event) => {
      if (this.socket === socket) this.lost(event.code)
    }
  }
  private lost(code: number) {
    this.socket = null
    this.joined = false
    this.pointers.clear()
    this.emit((x) => x.pointers?.())
    if (this.closed) return
    if (code === 4403) {
      this.update({ status: "denied", peers: [], live: null })
      return
    }
    this.tries = code === 4000 ? 0 : this.tries + 1
    this.update({ peers: [], live: code === 4000 ? this.state.live : null })
    this.settle()
    const wait = code === 4000 ? 200 : Math.min(10_000, 400 * 2 ** this.tries) * (0.7 + Math.random() * 0.6)
    this.retryTimer = setTimeout(() => this.connect(), wait)
  }
  /** Without a network, a socket stays open for a long while before the browser gives up on it. */
  private readonly drop = () => {
    const { socket } = this
    if (this.closed || socket === null) return
    this.lost(1006)
    socket.close()
  }
  private readonly wake = () => {
    if (this.closed || document.visibilityState === "hidden" || this.state.status === "denied") return
    if (this.socket === null) this.connect()
    else this.pulse()
  }
  private pulse() {
    if (this.socket?.readyState !== WebSocket.OPEN) return
    // A laptop that slept keeps a socket that looks open but leads nowhere.
    if (Date.now() - this.heard > SILENCE) this.drop()
    else this.send({ _tag: "Ping" })
  }
  close() {
    this.push()
    this.closed = true
    clearInterval(this.beat)
    clearTimeout(this.retryTimer)
    window.removeEventListener("online", this.wake)
    window.removeEventListener("offline", this.drop)
    document.removeEventListener("visibilitychange", this.wake)
    this.socket?.close()
  }

  private receive(message: ServerMessage) {
    switch (message._tag) {
      case "Welcome": {
        this.joined = true
        this.tries = 0
        // The server is right about everything except what was edited here since it answered.
        const mine = new Map(this.toSend)
        this.elements.clear()
        for (const e of message.elements) this.elements.set(e.id, e)
        mergeInto(this.elements, Array.from(mine.values()))
        this.toSend.clear()
        for (const e of mine.values()) if (this.elements.get(e.id) === e) this.toSend.set(e.id, e)
        for (const e of this.waiting.get(0) ?? []) this.acknowledged.set(e.id, e)
        this.waiting.delete(0)
        this.appState = message.appState
        this.update({ you: message.you, canEdit: message.canEdit, peers: message.peers, live: message.live })
        this.settle()
        this.emit((x) => x.appState?.(message.appState))
        this.emit((x) => x.elements?.(this.sorted(), true))
        this.emit((x) => x.keep?.())
        this.push()
        return
      }
      case "Update": {
        const accepted = mergeInto(this.elements, message.elements)
        for (const e of accepted) this.toSend.delete(e.id)
        if (accepted.length === 0) return
        this.emit((x) => x.elements?.(accepted, false))
        this.emit((x) => x.keep?.())
        return
      }
      case "Ack": {
        for (const e of this.waiting.get(message.seq) ?? []) this.acknowledged.set(e.id, e)
        this.waiting.delete(message.seq)
        return
      }
      case "Saved": {
        this.acknowledged.clear()
        this.settle()
        this.emit((x) => x.keep?.())
        return
      }
      case "AppState": {
        this.appState = message.appState
        this.emit((x) => x.appState?.(message.appState))
        return
      }
      case "Peers": {
        const ids = new Set(message.peers.map((p) => p.id))
        for (const id of this.pointers.keys()) if (!ids.has(id)) this.pointers.delete(id)
        this.update({ peers: message.peers })
        this.emit((x) => x.pointers?.())
        return
      }
      case "Pointer":
        return this.point(message)
      case "Live":
        return this.update({ live: message.live })
      case "Changed":
        return this.emit((x) => x.changed?.(message.what))
      case "Denied":
        return this.update({ status: "denied" })
      case "Pong":
        return
    }
  }
  private point(message: Pointer) {
    this.pointers.set(message.from, { pointer: message.pointer, button: message.button, selected: message.selected })
    this.emit((x) => x.pointers?.())
  }
}

export const useSession = (session: Session): SessionState => useSyncExternalStore(session.subscribe, session.getState)
