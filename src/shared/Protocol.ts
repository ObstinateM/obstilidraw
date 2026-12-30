import { Schema } from "effect"
import { AppState, Elements } from "./Domain.ts"

const Pointer = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  tool: Schema.Literals(["pointer", "laser"])
})

/** One browser could otherwise make the server repeat megabytes to all the others. */
export const MAX_SELECTED = 500
const Selected = Schema.Array(Schema.String.check(Schema.isMaxLength(100)))
const Title = Schema.String.check(Schema.isMaxLength(200))

export const Peer = Schema.Struct({
  id: Schema.String,
  userId: Schema.NullOr(Schema.String),
  name: Schema.String,
  color: Schema.String
})
export type Peer = typeof Peer.Type

export const Live = Schema.Struct({
  presenter: Peer,
  slide: Schema.Finite,
  slides: Schema.Finite,
  title: Schema.String,
  startedAt: Schema.Finite,
  hands: Schema.Array(Peer),
  followers: Schema.Array(Peer),
  view: Schema.NullOr(Schema.Struct({ x: Schema.Finite, y: Schema.Finite, width: Schema.Finite, height: Schema.Finite })),
  pointer: Schema.NullOr(Schema.Struct({ x: Schema.Finite, y: Schema.Finite }))
})
export type Live = typeof Live.Type

/** Browser to server. */
export const ClientMessage = Schema.Union([
  /** First message, and again after a reconnection with everything edited meanwhile. */
  Schema.TaggedStruct("Join", { elements: Elements }),
  Schema.TaggedStruct("Update", { seq: Schema.Finite, elements: Elements }),
  Schema.TaggedStruct("AppState", { appState: AppState }),
  Schema.TaggedStruct("Pointer", {
    pointer: Schema.NullOr(Pointer),
    button: Schema.Literals(["down", "up"]),
    selected: Selected.check(Schema.isMaxLength(MAX_SELECTED))
  }),
  Schema.TaggedStruct("LiveStart", { slides: Schema.Finite }),
  Schema.TaggedStruct("LiveSlide", {
    slide: Schema.Finite,
    title: Title,
    view: Live.fields.view
  }),
  Schema.TaggedStruct("LivePointer", { pointer: Live.fields.pointer }),
  Schema.TaggedStruct("LiveStop", {}),
  Schema.TaggedStruct("LiveFollow", { following: Schema.Boolean }),
  Schema.TaggedStruct("LiveHand", { up: Schema.Boolean }),
  Schema.TaggedStruct("Ping", {})
])
export type ClientMessage = typeof ClientMessage.Type

/** Server to browser. */
export const ServerMessage = Schema.Union([
  Schema.TaggedStruct("Welcome", {
    you: Peer,
    canEdit: Schema.Boolean,
    peers: Schema.Array(Peer),
    elements: Elements,
    appState: AppState,
    live: Schema.NullOr(Live)
  }),
  Schema.TaggedStruct("Update", { from: Schema.String, elements: Elements }),
  /** The server holds the elements of this sequence number in memory; Saved says when they are on disk. */
  Schema.TaggedStruct("Ack", { seq: Schema.Finite }),
  Schema.TaggedStruct("Saved", { rev: Schema.Finite }),
  Schema.TaggedStruct("AppState", { appState: AppState }),
  Schema.TaggedStruct("Peers", { peers: Schema.Array(Peer) }),
  Schema.TaggedStruct("Pointer", {
    from: Schema.String,
    pointer: Schema.NullOr(Pointer),
    button: Schema.Literals(["down", "up"]),
    selected: Schema.Array(Schema.String)
  }),
  Schema.TaggedStruct("Live", { live: Schema.NullOr(Live) }),
  /** Something outside the canvas changed; the browser refetches it. */
  Schema.TaggedStruct("Changed", { what: Schema.Literals(["comments", "title", "deck", "versions"]) }),
  Schema.TaggedStruct("Denied", { reason: Schema.String }),
  Schema.TaggedStruct("Pong", {})
])
export type ServerMessage = typeof ServerMessage.Type

export const ClientMessageJson = Schema.fromJsonString(ClientMessage)
export const ServerMessageJson = Schema.fromJsonString(ServerMessage)
