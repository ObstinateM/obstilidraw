import { PgClient } from "@effect/sql-pg"
import { Clock, Context, Deferred, Duration, Effect, Layer, Queue, RcMap, Schedule, type Scope, Semaphore } from "effect"
import { NotFound } from "../shared/Api.ts"
import type { Element } from "../shared/Domain.ts"
import { alive, byIndex, difference, mergeInto, searchText } from "../shared/elements.ts"
import type { ClientMessage, Live, Peer, ServerMessage } from "../shared/Protocol.ts"
import { says } from "../shared/messages.ts"
import { DbLayer } from "./Db.ts"

/** Edits closer than this belong to the same entry of the history. */
const VERSION_MINUTES = 10
const SAVE_AFTER = Duration.millis(1200)
/** Deleted elements are kept this long so that a browser coming back online cannot revive them. */
const TOMBSTONE_MS = 30 * 24 * 3600 * 1000
/** In characters. A browser that reads slower than its colleagues draw comes back and starts afresh. */
const MAX_WAITING = 60_000_000
/** Nobody edits an element this often between two messages: a larger jump would only lock it for the others. */
export const MAX_JUMP = 1_000_000

interface Connection {
  readonly peer: Peer
  readonly canEdit: boolean
  readonly queue: Queue.Queue<string>
  waiting: number
  readonly closed: Deferred.Deferred<void>
}

interface Author {
  readonly id: string | null
  readonly name: string
}

interface Room {
  readonly id: string
  readonly elements: Map<string, Element>
  appState: Record<string, unknown>
  rev: number
  dirty: boolean
  writing: boolean
  readonly authors: Map<string, Author>
  readonly connections: Map<string, Connection>
  live: Live | null
  readonly saving: Semaphore.Semaphore
}

export interface Joined {
  readonly peer: Peer
  /** Waits for the next messages, already encoded. */
  readonly outgoing: Effect.Effect<[string, ...Array<string>]>
  /** Ends when the server wants this browser to come back through the access check. */
  readonly closed: Effect.Effect<void>
  receive(message: ClientMessage): Effect.Effect<void>
}

/** App state that belongs to the drawing. The rest (zoom, tool, selection) stays in each browser. */
const SHARED_STATE = ["viewBackgroundColor", "gridSize", "gridStep", "gridModeEnabled"]
export const sharedState = (state: Readonly<Record<string, unknown>>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(state).filter(([k]) => SHARED_STATE.includes(k)))

const nonce = () => Math.floor(Math.random() * 2 ** 31)

export const describe = (before: ReadonlyArray<Element>, after: ReadonlyArray<Element>): string => {
  const d = difference(before, after)
  const parts = [
    d.added.length === 1 ? says("1 added") : says("{n} added", { n: d.added.length }),
    d.changed.length === 1 ? says("1 changed") : says("{n} changed", { n: d.changed.length }),
    d.removed === 1 ? says("1 deleted") : says("{n} deleted", { n: d.removed })
  ].filter((p) => !p.startsWith("0 "))
  return parts.length === 0 ? says("no visible change") : parts.join(", ")
}

/**
 * Every open drawing lives here, in memory, and every write goes through it:
 * the browsers over WebSocket, but also the REST API, MCP and version restores.
 * That is what keeps one single truth. One process only: two replicas would
 * each hold their own copy.
 */
export class Rooms extends Context.Service<Rooms, {
  join(drawingId: string, peer: Peer, canEdit: boolean): Effect.Effect<Joined, NotFound, Scope.Scope>
  /** Merges elements as `by` and saves at once. */
  apply(drawingId: string, elements: ReadonlyArray<Element>, by: Author): Effect.Effect<{ accepted: number; rev: number }, NotFound>
  /** Makes the drawing look like `elements` again, as a new edit. */
  restore(drawingId: string, elements: ReadonlyArray<Element>, appState: Record<string, unknown>, name: string, by: Author): Effect.Effect<{ rev: number }, NotFound>
  /** Current elements, including edits not yet saved. */
  current(drawingId: string): Effect.Effect<{ elements: ReadonlyArray<Element>; appState: Record<string, unknown>; rev: number }, NotFound>
  flush(drawingId: string): Effect.Effect<void>
  notify(drawingId: string, what: "comments" | "title" | "deck" | "versions"): Effect.Effect<void>
  /** Drops the connections so that each one comes back through the access check. */
  recheck(drawingId: string): Effect.Effect<void>
  /** Forgets every room without saving, after a backup was restored. */
  readonly dropAll: Effect.Effect<void>
  readonly online: Effect.Effect<ReadonlyMap<string, ReadonlyArray<Peer>>>
}>()("obstilidraw/Rooms") {
  static readonly layer = Layer.effect(
    Rooms,
    Effect.gen(function*() {
      const sql = yield* PgClient.PgClient
      const open = new Map<string, Room>()

      const post = (c: Connection, line: string) =>
        Effect.suspend(() => {
          if (c.waiting > MAX_WAITING) return Effect.asVoid(Deferred.succeed(c.closed, undefined))
          c.waiting += line.length
          return Effect.asVoid(Queue.offer(c.queue, line))
        })
      const send = (c: Connection, message: ServerMessage) => post(c, JSON.stringify(message))
      const broadcast = (room: Room, message: ServerMessage, except?: string) =>
        Effect.suspend(() => {
          const line = JSON.stringify(message)
          return Effect.forEach(
            Array.from(room.connections.values()).filter((c) => c.peer.id !== except),
            (c) => post(c, line),
            { discard: true }
          )
        })
      const peers = (room: Room) => Array.from(room.connections.values(), (c) => c.peer)

      const persist = Effect.fn("Rooms.persist")(function*(room: Room, forced?: string) {
        if (!room.dirty && forced === undefined) return
        room.dirty = false
        room.writing = true
        const authors = Array.from(room.authors.values())
        const now = yield* Clock.currentTimeMillis
        for (const e of room.elements.values()) {
          if (e.isDeleted && typeof e["updated"] === "number" && now - e["updated"] > TOMBSTONE_MS) room.elements.delete(e.id)
        }
        const all = Array.from(room.elements.values()).sort(byIndex)
        const visible = alive(all)
        const known = authors.filter((a) => a.id !== null)
        const last = known.at(-1)?.id ?? null
        yield* Effect.gen(function*() {
          const rows = yield* sql<{ rev: number }>`
            UPDATE drawings SET elements = ${sql.json(all)}, app_state = ${sql.json(room.appState)},
              search_body = ${searchText(visible)}, rev = rev + 1, updated_at = now(),
              updated_by = coalesce(${last}::uuid, updated_by)
            WHERE id = ${room.id} RETURNING rev`
          if (rows[0] === undefined) return
          room.rev = rows[0].rev
          for (const a of known) {
            yield* sql`INSERT INTO editors (drawing_id, user_id) VALUES (${room.id}, ${a.id})
              ON CONFLICT (drawing_id, user_id) DO UPDATE SET at = now()`
          }
          const recent = yield* sql<{ id: string; fresh: boolean; authors: Array<string>; name: string | null; elements: Array<Element> }>`
            SELECT id, name, authors, elements, created_at > now() - ${`${VERSION_MINUTES} minutes`}::interval AS fresh
            FROM versions WHERE drawing_id = ${room.id} ORDER BY created_at DESC LIMIT 2`
          const names = authors.map((a) => a.name)
          const [latest, previous] = recent
          if (forced === undefined && latest?.fresh === true && latest.name === null) {
            const merged = Array.from(new Set([...latest.authors, ...names]))
            yield* sql`UPDATE versions SET elements = ${sql.json(visible)}, app_state = ${sql.json(room.appState)},
              authors = ${sql.json(merged)}, summary = ${describe(previous?.elements ?? [], visible)} WHERE id = ${latest.id}`
          } else {
            yield* sql`INSERT INTO versions (id, drawing_id, name, summary, authors, elements, app_state) VALUES (
              ${crypto.randomUUID()}, ${room.id}, ${forced ?? null}, ${describe(latest?.elements ?? [], visible)},
              ${sql.json(names)}, ${sql.json(visible)}, ${sql.json(room.appState)})`
          }
        }).pipe(sql.withTransaction)
        for (const a of authors) room.authors.delete(a.id ?? a.name)
        room.writing = false
        // Browsers forget their edits on this message: it must cover everything acknowledged so far.
        if (!room.dirty) yield* broadcast(room, { _tag: "Saved", rev: room.rev })
      })

      const save = (room: Room, forced?: string) =>
        room.saving.withPermit(
          persist(room, forced).pipe(
            Effect.onError(() => Effect.sync(() => {
              room.dirty = true
              room.writing = false
            }))
          )
        )

      const rooms = yield* RcMap.make({
        idleTimeToLive: Duration.seconds(20),
        lookup: Effect.fnUntraced(function*(id: string) {
          const rows = yield* sql<{ elements: Array<Element>; appState: Record<string, unknown>; rev: number }>`
            SELECT elements, app_state, rev FROM drawings WHERE id = ${id}`.pipe(Effect.orDie)
          const row = rows[0]
          if (row === undefined) return yield* new NotFound({ message: says("This drawing does not exist") })
          const room: Room = {
            id,
            elements: new Map(row.elements.map((e) => [e.id, e])),
            appState: row.appState,
            rev: row.rev,
            dirty: false,
            writing: false,
            authors: new Map(),
            connections: new Map(),
            live: null,
            saving: yield* Semaphore.make(1)
          }
          open.set(id, room)
          yield* Effect.addFinalizer(() =>
            save(room).pipe(
              Effect.catchCause((cause) => Effect.logError("A drawing could not be saved when it was closed", cause)),
              Effect.ensuring(Effect.sync(() => { if (open.get(id) === room) open.delete(id) }))
            )
          )
          yield* Effect.suspend(() => room.dirty ? save(room) : Effect.void).pipe(
            Effect.catchCause((cause) => Effect.logError("A drawing could not be saved, will try again", cause)),
            Effect.repeat(Schedule.spaced(SAVE_AFTER)),
            Effect.forkScoped
          )
          return room
        })
      })

      const using = <A, E>(id: string, f: (room: Room) => Effect.Effect<A, E>): Effect.Effect<A, E | NotFound> =>
        Effect.scoped(Effect.flatMap(RcMap.get(rooms, id), f))

      const merge = Effect.fnUntraced(function*(room: Room, incoming: ReadonlyArray<Element>, by: Author, from: string) {
        const accepted = mergeInto(room.elements, incoming.map((e) => {
          const limit = (room.elements.get(e.id)?.version ?? 0) + MAX_JUMP
          return e.version > limit ? { ...e, version: limit } : e
        }))
        if (accepted.length > 0) {
          room.dirty = true
          room.authors.set(by.id ?? by.name, by)
          yield* broadcast(room, { _tag: "Update", from, elements: accepted }, from)
        }
        return accepted
      })

      const setLive = Effect.fnUntraced(function*(room: Room, live: Live | null) {
        room.live = live
        yield* broadcast(room, { _tag: "Live", live })
      })

      /** Edits that changed nothing trigger no save, yet their sender waits to hear that all is on disk. */
      const settled = (room: Room, me: Connection) =>
        room.dirty || room.writing ? Effect.void : send(me, { _tag: "Saved", rev: room.rev })

      const leave = Effect.fnUntraced(function*(room: Room, { peer }: Connection) {
        if (!room.connections.delete(peer.id)) return
        yield* broadcast(room, { _tag: "Peers", peers: peers(room) })
        const live = room.live
        if (live === null) return
        if (live.presenter.id === peer.id) return yield* setLive(room, null)
        if ([...live.followers, ...live.hands].some((p) => p.id === peer.id)) {
          yield* setLive(room, {
            ...live,
            followers: live.followers.filter((p) => p.id !== peer.id),
            hands: live.hands.filter((p) => p.id !== peer.id)
          })
        }
      })
      /** Takes effect here and now, whether or not the browser reads what it is told. */
      const cutAll = (room: Room) =>
        Effect.forEach(Array.from(room.connections.values()), (c) =>
          leave(room, c).pipe(Effect.andThen(Deferred.succeed(c.closed, undefined))), { discard: true })

      const receive = (room: Room, me: Connection) =>
        Effect.fnUntraced(function*(message: ClientMessage) {
          if (!room.connections.has(me.peer.id)) return
          const author: Author = { id: me.peer.userId, name: me.peer.name }
          const live = room.live
          const presenting = live !== null && live.presenter.id === me.peer.id
          switch (message._tag) {
            case "Join": {
              if (me.canEdit) yield* merge(room, message.elements, author, me.peer.id)
              yield* send(me, {
                _tag: "Welcome",
                you: me.peer,
                canEdit: me.canEdit,
                peers: peers(room),
                elements: Array.from(room.elements.values()).sort(byIndex),
                appState: room.appState,
                live: room.live
              })
              return yield* settled(room, me)
            }
            case "Update": {
              if (!me.canEdit) return
              yield* merge(room, message.elements, author, me.peer.id)
              // What lost against a newer edit is sent back, so the sender converges too.
              const newer = message.elements.flatMap((e) => {
                const mine = room.elements.get(e.id)
                return mine !== undefined && (mine.version !== e.version || mine.versionNonce !== e.versionNonce) ? [mine] : []
              })
              if (newer.length > 0) yield* send(me, { _tag: "Update", from: "server", elements: newer })
              yield* send(me, { _tag: "Ack", seq: message.seq })
              return yield* settled(room, me)
            }
            case "AppState": {
              if (!me.canEdit) return
              room.appState = { ...room.appState, ...sharedState(message.appState) }
              room.dirty = true
              return yield* broadcast(room, { _tag: "AppState", appState: room.appState }, me.peer.id)
            }
            case "Pointer":
              return yield* broadcast(room, {
                _tag: "Pointer", from: me.peer.id, pointer: message.pointer, button: message.button, selected: message.selected
              }, me.peer.id)
            case "LiveStart": {
              if (!me.canEdit || (live !== null && !presenting)) return
              return yield* setLive(room, {
                presenter: me.peer, slide: 0, slides: message.slides, title: "", startedAt: yield* Clock.currentTimeMillis,
                hands: [], followers: [], view: null, pointer: null
              })
            }
            case "LiveSlide":
              return presenting ? yield* setLive(room, { ...live, slide: message.slide, title: message.title, view: message.view, pointer: null }) : undefined
            case "LivePointer":
              return presenting ? yield* setLive(room, { ...live, pointer: message.pointer }) : undefined
            case "LiveStop":
              return presenting ? yield* setLive(room, null) : undefined
            case "LiveFollow": {
              if (live === null || presenting) return
              const others = live.followers.filter((p) => p.id !== me.peer.id)
              return yield* setLive(room, {
                ...live,
                followers: message.following ? [...others, me.peer] : others,
                hands: message.following ? live.hands : live.hands.filter((p) => p.id !== me.peer.id)
              })
            }
            case "LiveHand": {
              if (live === null || presenting) return
              const others = live.hands.filter((p) => p.id !== me.peer.id)
              return yield* setLive(room, { ...live, hands: message.up ? [...others, me.peer] : others })
            }
            case "Ping":
              return yield* send(me, { _tag: "Pong" })
          }
        })

      const join = Effect.fn("Rooms.join")(function*(drawingId: string, peer: Peer, canEdit: boolean) {
        const room = yield* RcMap.get(rooms, drawingId)
        const me: Connection = {
          peer, canEdit, queue: yield* Queue.unbounded<string>(), waiting: 0, closed: yield* Deferred.make<void>()
        }
        yield* Effect.acquireRelease(
          Effect.sync(() => room.connections.set(peer.id, me)).pipe(
            Effect.andThen(Effect.suspend(() => broadcast(room, { _tag: "Peers", peers: peers(room) }, peer.id)))
          ),
          () => leave(room, me)
        )
        return {
          peer,
          outgoing: Queue.takeAll(me.queue).pipe(
            Effect.tap((lines) => Effect.sync(() => { for (const line of lines) me.waiting -= line.length }))
          ),
          closed: Deferred.await(me.closed),
          receive: receive(room, me)
        }
      })

      return Rooms.of({
        join,
        apply: (id, elements, by) =>
          using(id, (room) =>
            merge(room, elements, by, "server").pipe(
              Effect.tap(() => save(room)),
              Effect.map((accepted) => ({ accepted: accepted.length, rev: room.rev })),
              Effect.orDie
            )),
        restore: (id, elements, appState, name, by) =>
          using(id, Effect.fnUntraced(function*(room) {
            const now = yield* Clock.currentTimeMillis
            const target = new Map(alive(elements).map((e) => [e.id, e]))
            const next: Array<Element> = []
            for (const e of room.elements.values()) {
              if (!target.has(e.id) && !e.isDeleted) {
                next.push({ ...e, isDeleted: true, version: e.version + 1, versionNonce: nonce(), updated: now })
              }
            }
            for (const e of target.values()) {
              const version = Math.max(e.version, room.elements.get(e.id)?.version ?? 0) + 1
              next.push({ ...e, version, versionNonce: nonce(), updated: now })
            }
            yield* save(room)
            yield* merge(room, next, by, "server")
            room.appState = sharedState(appState)
            yield* broadcast(room, { _tag: "AppState", appState: room.appState })
            yield* save(room, name)
            yield* broadcast(room, { _tag: "Changed", what: "versions" })
            return { rev: room.rev }
          }, Effect.orDie)),
        current: (id) =>
          using(id, (room) =>
            Effect.succeed({ elements: Array.from(room.elements.values()).sort(byIndex), appState: room.appState, rev: room.rev })),
        flush: (id) => Effect.suspend(() => {
          const room = open.get(id)
          return room === undefined ? Effect.void : save(room).pipe(Effect.orDie)
        }),
        notify: (id, what) => Effect.suspend(() => {
          const room = open.get(id)
          return room === undefined ? Effect.void : broadcast(room, { _tag: "Changed", what })
        }),
        recheck: (id) => Effect.suspend(() => {
          const room = open.get(id)
          return room === undefined ? Effect.void : cutAll(room)
        }),
        dropAll: Effect.suspend(() =>
          Effect.forEach(Array.from(open.values()), (room) => {
            room.dirty = false
            return cutAll(room).pipe(Effect.andThen(RcMap.invalidate(rooms, room.id)))
          }, { discard: true })
        ),
        online: Effect.sync(() => new Map(Array.from(open.values(), (r) => [r.id, peers(r)] as const)))
      })
    })
  ).pipe(Layer.provide(DbLayer))
}

export type { Author }
