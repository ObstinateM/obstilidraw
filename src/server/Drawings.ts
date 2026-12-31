import { PgClient } from "@effect/sql-pg"
import { Context, Effect, Layer, Option } from "effect"
import { CurrentCaller, Forbidden, Invalid, NotFound, type Unauthorized } from "../shared/Api.ts"
import type {
  Access as Level, Deck, Drawing, DrawingSummary, Element, Person, SearchHit, Version, VersionSummary
} from "../shared/Domain.ts"
import { allows, emptyDeck } from "../shared/Domain.ts"
import { difference, fileIds, fold, indexAfter, inOrder, searchText, textOf } from "../shared/elements.ts"
import type { Peer } from "../shared/Protocol.ts"
import { says } from "../shared/messages.ts"
import { Access } from "./Access.ts"
import { DbLayer } from "./Db.ts"
import { requireUser } from "./Identity.ts"
import { describe, Rooms, sharedState, MAX_JUMP } from "./Rooms.ts"
import { Storage } from "./Storage.ts"

type Failure = NotFound | Forbidden | Unauthorized | Invalid
type Do<A> = Effect.Effect<A, Failure, CurrentCaller>

export interface FileContent {
  readonly mime: string
  readonly data: Uint8Array
}

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml", "image/bmp", "image/avif", "image/x-icon"]
export const MAX_FILE = 20 * 1024 * 1024
const MAX_FILES = 300_000_000

/** The people behind the connections of a room: somebody with two tabs counts once. */
export const faces = (peers: ReadonlyArray<Peer>): ReadonlyArray<Person> =>
  Array.from(new Map(peers.map((p) => [p.userId ?? p.id, { id: p.userId ?? p.id, name: p.name, color: p.color }])).values())

/**
 * Drawings, their history, their images and the search over them.
 * @effect-expect-leaking CurrentCaller
 */
export class Drawings extends Context.Service<Drawings, {
  list(filter: { readonly collectionId?: string | undefined; readonly trash?: boolean; readonly recent?: boolean }): Do<ReadonlyArray<DrawingSummary>>
  summary(id: string): Do<DrawingSummary>
  create(input: {
    readonly id?: string | undefined
    readonly title: string
    readonly collectionId?: string | undefined
    readonly elements?: ReadonlyArray<Element> | undefined
    readonly appState?: Readonly<Record<string, unknown>> | undefined
  }): Do<DrawingSummary>
  get(id: string): Do<Drawing>
  update(id: string, input: { readonly title?: string | undefined; readonly collectionId?: string | undefined }): Do<DrawingSummary>
  putElements(id: string, elements: ReadonlyArray<Element>): Do<{ readonly accepted: number; readonly rev: number }>
  setDeck(id: string, deck: Deck): Do<Deck>
  copy(id: string): Do<DrawingSummary>
  trash(id: string): Do<void>
  untrash(id: string): Do<void>
  destroy(id: string): Do<void>
  readonly emptyTrash: Do<{ readonly deleted: number }>
  versions(id: string): Do<ReadonlyArray<VersionSummary>>
  nameVersion(id: string, name: string): Do<VersionSummary>
  version(id: string, version: string): Do<Version>
  renameVersion(id: string, version: string, name: string): Do<void>
  restoreVersion(id: string, version: string): Do<{ readonly rev: number }>
  copyVersion(id: string, version: string): Do<DrawingSummary>
  search(input: {
    readonly q: string
    readonly where?: "title" | "text" | "comment" | undefined
    readonly collectionId?: string | undefined
    readonly userId?: string | undefined
    readonly days?: number | undefined
  }): Do<ReadonlyArray<SearchHit>>
  putFile(id: string, fileId: string, file: FileContent): Do<void>
  file(id: string, fileId: string): Do<FileContent>
  /** Images used by these elements. Missing ones are left out. No access check. */
  filesFor(id: string, elements: ReadonlyArray<Element>): Effect.Effect<ReadonlyMap<string, FileContent>>
  /** Erases what has been in the trash for 30 days and the old automatic versions. */
  readonly sweep: Effect.Effect<void>
}>()("obstilidraw/Drawings") {
  static readonly layer = Layer.effect(
    Drawings,
    Effect.gen(function*() {
      const sql = yield* PgClient.PgClient
      const access = yield* Access
      const rooms = yield* Rooms
      const storage = yield* Storage

      interface Row {
        readonly id: string
        readonly title: string
        readonly collectionId: string
        readonly collectionName: string
        readonly personalOf: string | null
        readonly teamAccess: "read" | "edit" | null
        readonly inCollection: Level | null
        readonly onDrawing: Level | null
        readonly rev: number
        readonly createdAt: Date
        readonly updatedAt: Date
        readonly updatedBy: Person | null
        readonly people: ReadonlyArray<Person>
        readonly mentions: number
        readonly deletedAt: Date | null
        readonly deletedBy: Person | null
      }

      const person = (column: string) =>
        sql`(SELECT json_build_object('id', p.id, 'name', p.name, 'color', p.color) FROM users p WHERE p.id = ${sql(column)})`

      const select = (userId: string | null) =>
        sql`SELECT d.id, d.title, d.collection_id, c.name AS collection_name, c.personal_of, c.team_access,
              cm.access AS in_collection, dm.access AS on_drawing, d.rev, d.created_at, d.updated_at, d.deleted_at,
              ${person("d.updated_by")} AS updated_by, ${person("d.deleted_by")} AS deleted_by,
              (SELECT coalesce(json_agg(json_build_object('id', p.id, 'name', p.name, 'color', p.color)), '[]') FROM (
                SELECT u.* FROM editors e JOIN users u ON u.id = e.user_id WHERE e.drawing_id = d.id ORDER BY e.at DESC LIMIT 4
              ) p) AS people,
              (SELECT count(DISTINCT t.id)::int FROM threads t JOIN comments k ON k.thread_id = t.id
                JOIN mentions m ON m.comment_id = k.id AND m.user_id = ${userId}
                WHERE t.drawing_id = d.id AND t.resolved_at IS NULL) AS mentions
            FROM drawings d JOIN collections c ON c.id = d.collection_id
            LEFT JOIN collection_members cm ON cm.collection_id = c.id AND cm.user_id = ${userId}
            LEFT JOIN drawing_members dm ON dm.drawing_id = d.id AND dm.user_id = ${userId}`

      const present = Effect.fnUntraced(function*(rows: ReadonlyArray<Row>, levels: (row: Row) => Level) {
        const online = yield* rooms.online
        return rows.map((r): DrawingSummary => ({
          id: r.id,
          title: r.title,
          collectionId: r.collectionId,
          collectionName: r.collectionName,
          access: levels(r),
          rev: r.rev,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          updatedBy: r.updatedBy,
          people: r.people,
          live: faces(online.get(r.id) ?? []),
          mentions: r.mentions,
          deletedAt: r.deletedAt,
          deletedBy: r.deletedBy
        }))
      })

      /** The same rules as Access, on rows already joined, so that a list costs one query. */
      const levelOf = (user: { readonly id: string; readonly role: string }, write: boolean) => (r: Row): Level => {
        const manages = r.personalOf === null ? user.role === "admin" : r.personalOf === user.id
        const all = [manages ? "manage" as const : null, r.personalOf === null ? r.teamAccess : null, r.inCollection, r.onDrawing]
        const level: Level = allows(all.find((l) => l === "manage") ?? null, "manage")
          ? "manage"
          : all.includes("edit") ? "edit" : "comment"
        if (!write) return "read"
        return user.role === "read" ? "comment" : level
      }

      const personal = Effect.fnUntraced(function*(userId: string) {
        const rows = yield* sql<{ id: string }>`SELECT id FROM collections WHERE personal_of = ${userId}`
        return rows[0]!.id
      })

      const summary = Effect.fn("Drawings.summary")(function*(id: string) {
        const granted = yield* access.drawing(id, "read")
        const { user } = yield* CurrentCaller
        const rows = yield* sql<Row>`${select(user?.id ?? null)} WHERE d.id = ${id}`
        const [one] = yield* present(rows, () => granted.access)
        return one!
      }, Effect.catchTag("SqlError", Effect.die))

      const list = Effect.fn("Drawings.list")(function*(
        filter: { readonly collectionId?: string | undefined; readonly trash?: boolean; readonly recent?: boolean }
      ) {
        const user = yield* requireUser()
        const { key } = yield* CurrentCaller
        if (filter.collectionId !== undefined) yield* access.collection(filter.collectionId, "read")
        const only = filter.collectionId ?? key?.collectionId ?? null
        const rows = yield* sql<Row>`${select(user.id)}
          ${filter.recent === true ? sql`JOIN visits v ON v.drawing_id = d.id AND v.user_id = ${user.id}` : sql``}
          WHERE (c.personal_of = ${user.id} OR dm.access IS NOT NULL OR (c.personal_of IS NULL AND
              (${user.role === "admin"} OR c.team_access IS NOT NULL OR cm.access IS NOT NULL)))
            AND ${filter.trash === true ? sql`d.deleted_at IS NOT NULL` : sql`d.deleted_at IS NULL`}
            AND (${only}::uuid IS NULL OR d.collection_id = ${only}::uuid)
          ORDER BY ${filter.recent === true ? sql`v.at DESC LIMIT 12` : filter.trash === true ? sql`d.deleted_at DESC` : sql`d.updated_at DESC`}`
        const level = levelOf(user, key?.write !== false)
        return yield* present(filter.trash === true ? rows.filter((r) => allows(level(r), "edit")) : rows, level)
      }, Effect.catchTag("SqlError", Effect.die))

      const create: Drawings["Service"]["create"] = Effect.fn("Drawings.create")(function*(input) {
        const user = yield* requireUser("write")
        const collectionId = input.collectionId ?? (yield* CurrentCaller).key?.collectionId ?? (yield* personal(user.id))
        yield* access.collection(collectionId, "edit")
        const id = input.id ?? crypto.randomUUID()
        const elements = inOrder(input.elements ?? []).map((e) => ({ ...e, version: Math.min(e.version, MAX_JUMP) }))
        const state = sharedState(input.appState ?? {})
        const inserted = yield* sql.withTransaction(Effect.gen(function*() {
          const rows = yield* sql`
            INSERT INTO drawings (id, collection_id, title, search_title, search_body, elements, app_state, created_by, updated_by)
            VALUES (${id}, ${collectionId}, ${input.title}, ${fold(input.title)}, ${searchText(elements)},
              ${sql.json(elements)}, ${sql.json(state)}, ${user.id}, ${user.id})
            ON CONFLICT (id) DO NOTHING RETURNING id`
          if (rows.length === 0) return false
          yield* sql`INSERT INTO editors (drawing_id, user_id) VALUES (${id}, ${user.id})`
          yield* sql`INSERT INTO versions (id, drawing_id, summary, authors, elements, app_state) VALUES (
            ${crypto.randomUUID()}, ${id}, ${elements.length === 0 ? says("created") : describe([], elements)},
            ${sql.json([user.name])}, ${sql.json(elements)}, ${sql.json(state)})`
          return true
        }))
        // The same id twice is a browser retrying after a lost answer: its edits come through the room.
        if (!inserted) yield* access.drawing(id, "edit")
        return yield* summary(id)
      }, Effect.catchTag("SqlError", Effect.die))

      const get = Effect.fn("Drawings.get")(function*(id: string) {
        const head = yield* summary(id)
        const { user } = yield* CurrentCaller
        if (user !== null) {
          yield* sql`INSERT INTO visits (drawing_id, user_id) VALUES (${id}, ${user.id})
            ON CONFLICT (drawing_id, user_id) DO UPDATE SET at = now()`
        }
        const now = yield* rooms.current(id)
        const rows = yield* sql<{ deck: Deck | null }>`SELECT deck FROM drawings WHERE id = ${id}`
        const deck = rows[0]?.deck ?? emptyDeck
        // What the speaker wrote for themself is not for the audience.
        const shown = allows(head.access, "edit") ? deck : { ...deck, slides: deck.slides.map((s) => ({ ...s, notes: "" })) }
        return { ...head, rev: now.rev, elements: now.elements, appState: now.appState, deck: shown }
      }, Effect.catchTag("SqlError", Effect.die))

      const update: Drawings["Service"]["update"] = Effect.fn("Drawings.update")(function*(id, input) {
        yield* requireUser("write")
        const at = yield* access.drawing(id, "edit")
        if (input.collectionId !== undefined && input.collectionId !== at.collectionId) {
          yield* access.collection(at.collectionId, "edit")
          yield* access.collection(input.collectionId, "edit")
          yield* sql`UPDATE drawings SET collection_id = ${input.collectionId} WHERE id = ${id}`
          yield* rooms.recheck(id)
        }
        if (input.title !== undefined) {
          yield* sql`UPDATE drawings SET title = ${input.title}, search_title = ${fold(input.title)}, updated_at = now() WHERE id = ${id}`
          yield* rooms.notify(id, "title")
        }
        return yield* summary(id)
      }, Effect.catchTag("SqlError", Effect.die))

      /** The history shows what was erased before sharing, and undoing it is for the team: a link opens neither. */
      const inHouse = Effect.fnUntraced(function*(id: string, need: Level) {
        const at = yield* access.drawing(id, need)
        if (!allows(at.own, need)) return yield* new Forbidden({ message: says("The public link does not allow this") })
      })

      const copyFiles = Effect.fnUntraced(function*(from: string, to: string) {
        // The stored object is shared: the new row points to the same key.
        yield* sql`INSERT INTO files (drawing_id, id, mime, size, storage_key)
          SELECT ${to}::uuid, id, mime, size, storage_key FROM files WHERE drawing_id = ${from}`
      })

      const duplicate = Effect.fnUntraced(function*(
        id: string, title: string, elements: ReadonlyArray<Element>, appState: Readonly<Record<string, unknown>>
      ) {
        const at = yield* access.drawing(id, "read")
        const mayStay = yield* access.collection(at.collectionId, "edit").pipe(Effect.option)
        const made = yield* create({
          title: title.slice(0, 200),
          elements,
          appState,
          collectionId: Option.isSome(mayStay) ? at.collectionId : undefined
        })
        yield* copyFiles(id, made.id)
        return made
      })

      const removeForever = Effect.fnUntraced(function*(ids: ReadonlyArray<string>) {
        if (ids.length === 0) return
        const orphans = yield* sql.withTransaction(Effect.gen(function*() {
          const keys = yield* sql<{ storageKey: string }>`SELECT DISTINCT storage_key FROM files WHERE ${sql.in("drawing_id", ids)}`
          yield* sql`DELETE FROM drawings WHERE ${sql.in("id", ids)}`
          if (keys.length === 0) return []
          const kept = yield* sql<{ storageKey: string }>`SELECT storage_key FROM files WHERE ${sql.in("storage_key", keys.map((k) => k.storageKey))}`
          const still = new Set(kept.map((k) => k.storageKey))
          return keys.map((k) => k.storageKey).filter((k) => !still.has(k))
        }))
        yield* Effect.forEach(orphans, (key) =>
          storage.remove(key).pipe(Effect.catch((e) => Effect.logWarning("An image could not be erased", key, e.message))), { concurrency: 4, discard: true })
        yield* Effect.forEach(ids, (id) => rooms.recheck(id), { discard: true })
      })

      const oneVersion = Effect.fnUntraced(function*(id: string, version: string) {
        const rows = yield* sql<{
          id: string; name: string | null; summary: string; authors: Array<string>; createdAt: Date
          elements: Array<Element>; appState: Record<string, unknown>
        }>`SELECT * FROM versions WHERE id = ${version} AND drawing_id = ${id}`
        const row = rows[0]
        if (row === undefined) return yield* new NotFound({ message: says("This version no longer exists") })
        return row
      })

      const search: Drawings["Service"]["search"] = Effect.fn("Drawings.search")(function*(input) {
        const user = yield* requireUser()
        const { key } = yield* CurrentCaller
        const q = fold(input.q.trim())
        if (q.length < 2) return yield* new Invalid({ message: says("Type at least two letters") })
        const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`
        if (input.collectionId !== undefined) yield* access.collection(input.collectionId, "read")
        const only = input.collectionId ?? key?.collectionId ?? null
        const visible = sql`d.deleted_at IS NULL
          AND (c.personal_of = ${user.id} OR dm.access IS NOT NULL OR (c.personal_of IS NULL AND
            (${user.role === "admin"} OR c.team_access IS NOT NULL OR cm.access IS NOT NULL)))
          AND (${only}::uuid IS NULL OR d.collection_id = ${only}::uuid)
          AND (${input.days ?? null}::int IS NULL OR d.updated_at > now() - make_interval(days => ${input.days ?? null}::int))`
        const tables = sql`drawings d JOIN collections c ON c.id = d.collection_id
          LEFT JOIN collection_members cm ON cm.collection_id = c.id AND cm.user_id = ${user.id}
          LEFT JOIN drawing_members dm ON dm.drawing_id = d.id AND dm.user_id = ${user.id}`
        const touchedBy = sql`(${input.userId ?? null}::uuid IS NULL OR EXISTS (
          SELECT 1 FROM editors e WHERE e.drawing_id = d.id AND e.user_id = ${input.userId ?? null}::uuid))`
        const hits: Array<SearchHit> = []
        if (input.where === undefined || input.where === "title") {
          const rows = yield* sql<{ id: string; title: string; collectionName: string; rev: number }>`
            SELECT d.id, d.title, d.rev, c.name AS collection_name FROM ${tables}
            WHERE d.search_title LIKE ${like} AND ${visible} AND ${touchedBy} ORDER BY d.updated_at DESC LIMIT 30`
          for (const r of rows) {
            hits.push({ drawingId: r.id, title: r.title, collectionName: r.collectionName, kind: "title", elementId: null, text: r.title, author: null, rev: r.rev })
          }
        }
        if (input.where === undefined || input.where === "text") {
          const rows = yield* sql<{ id: string; title: string; collectionName: string; rev: number; elements: Array<Element> }>`
            SELECT d.id, d.title, d.rev, d.elements, c.name AS collection_name FROM ${tables}
            WHERE d.search_body LIKE ${like} AND ${visible} AND ${touchedBy} ORDER BY d.updated_at DESC LIMIT 30`
          for (const r of rows) {
            const found = r.elements.filter((e) => !e.isDeleted && fold(textOf(e)).includes(q)).slice(0, 4)
            for (const e of found) {
              hits.push({ drawingId: r.id, title: r.title, collectionName: r.collectionName, kind: "text", elementId: e.id, text: textOf(e).slice(0, 300), author: null, rev: r.rev })
            }
          }
        }
        if (input.where === undefined || input.where === "comment") {
          const rows = yield* sql<{ id: string; title: string; collectionName: string; rev: number; body: string; author: Person | null; guestName: string | null }>`
            SELECT d.id, d.title, d.rev, c.name AS collection_name, k.body, k.guest_name, ${person("k.user_id")} AS author
            FROM comments k JOIN threads t ON t.id = k.thread_id JOIN ${tables} ON d.id = t.drawing_id
            WHERE k.search_body LIKE ${like} AND ${visible}
              AND (${input.userId ?? null}::uuid IS NULL OR k.user_id = ${input.userId ?? null}::uuid)
            ORDER BY k.created_at DESC LIMIT 30`
          for (const r of rows) {
            hits.push({
              drawingId: r.id, title: r.title, collectionName: r.collectionName, kind: "comment", elementId: null, text: r.body, rev: r.rev,
              author: r.author ?? { id: "guest", name: r.guestName ?? says("Guest"), color: "#e9ecef" }
            })
          }
        }
        return hits
      }, Effect.catchTag("SqlError", Effect.die))

      return Drawings.of({
        list,
        summary,
        create,
        get,
        update,
        putElements: Effect.fn("Drawings.putElements")(function*(id, elements) {
          const user = yield* requireUser("write")
          yield* access.drawing(id, "edit")
          const now = yield* rooms.current(id)
          const known = new Map(now.elements.map((e) => [e.id, e["index"]]))
          let last = now.elements.reduce<string | null>((max, e) =>
            typeof e["index"] === "string" && (max === null || e["index"] > max) ? e["index"] : max, null)
          // A script may not know about the order: what it adds goes on top, what it changes stays in place.
          const placed = elements.map((e) => {
            if (typeof e["index"] === "string") return e
            const index = known.get(e.id)
            if (typeof index === "string") return { ...e, index }
            last = indexAfter(last)
            return { ...e, index: last }
          })
          return yield* rooms.apply(id, placed, { id: user.id, name: user.name })
        }),
        setDeck: Effect.fn("Drawings.setDeck")(function*(id, deck) {
          yield* access.drawing(id, "edit")
          yield* sql`UPDATE drawings SET deck = ${sql.json(deck)} WHERE id = ${id}`
          yield* rooms.notify(id, "deck")
          return deck
        }, Effect.catchTag("SqlError", Effect.die)),
        copy: Effect.fn("Drawings.copy")(function*(id) {
          const from = yield* summary(id)
          const now = yield* rooms.current(id)
          return yield* duplicate(id, `${from.title} (copie)`, now.elements.filter((e) => !e.isDeleted), now.appState)
        }, Effect.catchTag("SqlError", Effect.die)),
        trash: Effect.fn("Drawings.trash")(function*(id) {
          const user = yield* requireUser("write")
          yield* inHouse(id, "edit")
          yield* rooms.flush(id)
          yield* sql`UPDATE drawings SET deleted_at = now(), deleted_by = ${user.id} WHERE id = ${id}`
          yield* rooms.recheck(id)
        }, Effect.catchTag("SqlError", Effect.die)),
        untrash: Effect.fn("Drawings.untrash")(function*(id) {
          yield* requireUser("write")
          yield* inHouse(id, "edit")
          yield* sql`UPDATE drawings SET deleted_at = NULL, deleted_by = NULL WHERE id = ${id}`
        }, Effect.catchTag("SqlError", Effect.die)),
        destroy: Effect.fn("Drawings.destroy")(function*(id) {
          yield* requireUser("write")
          yield* inHouse(id, "edit")
          const rows = yield* sql`SELECT 1 FROM drawings WHERE id = ${id} AND deleted_at IS NOT NULL`
          if (rows.length === 0) return yield* new Invalid({ message: says("Put this drawing in the trash first") })
          yield* removeForever([id])
        }, Effect.catchTag("SqlError", Effect.die)),
        emptyTrash: Effect.gen(function*() {
          yield* requireUser("write")
          const rows = yield* list({ trash: true })
          yield* removeForever(rows.map((r) => r.id))
          return { deleted: rows.length }
        }).pipe(Effect.catchTag("SqlError", Effect.die)),
        versions: Effect.fn("Drawings.versions")(function*(id) {
          yield* requireUser()
          yield* inHouse(id, "read")
          yield* rooms.flush(id)
          return yield* sql<VersionSummary>`SELECT id, name, summary, authors, created_at FROM versions
            WHERE drawing_id = ${id} ORDER BY created_at DESC LIMIT 200`
        }, Effect.catchTag("SqlError", Effect.die)),
        nameVersion: Effect.fn("Drawings.nameVersion")(function*(id, name) {
          yield* requireUser("write")
          yield* inHouse(id, "edit")
          yield* rooms.flush(id)
          const rows = yield* sql<VersionSummary>`UPDATE versions SET name = ${name} WHERE id = (
            SELECT id FROM versions WHERE drawing_id = ${id} ORDER BY created_at DESC LIMIT 1)
            RETURNING id, name, summary, authors, created_at`
          yield* rooms.notify(id, "versions")
          return rows[0]!
        }, Effect.catchTag("SqlError", Effect.die)),
        version: Effect.fn("Drawings.version")(function*(id, version) {
          yield* requireUser()
          yield* inHouse(id, "read")
          const row = yield* oneVersion(id, version)
          const before = yield* sql<{ elements: Array<Element> }>`SELECT elements FROM versions
            WHERE drawing_id = ${id} AND created_at < (SELECT created_at FROM versions WHERE id = ${version}) ORDER BY created_at DESC LIMIT 1`
          return { ...row, ...difference(before[0]?.elements ?? [], row.elements) }
        }, Effect.catchTag("SqlError", Effect.die)),
        renameVersion: Effect.fn("Drawings.renameVersion")(function*(id, version, name) {
          yield* requireUser("write")
          yield* inHouse(id, "edit")
          yield* oneVersion(id, version)
          yield* sql`UPDATE versions SET name = ${name} WHERE id = ${version}`
          yield* rooms.notify(id, "versions")
        }, Effect.catchTag("SqlError", Effect.die)),
        restoreVersion: Effect.fn("Drawings.restoreVersion")(function*(id, version) {
          const user = yield* requireUser("write")
          yield* inHouse(id, "edit")
          const row = yield* oneVersion(id, version)
          // Pages put this date in the language and the time zone of the reader.
          const name = says("Back to the version: {when}", { when: row.createdAt.toISOString() })
          return yield* rooms.restore(id, row.elements, row.appState, name, { id: user.id, name: user.name })
        }, Effect.catchTag("SqlError", Effect.die)),
        copyVersion: Effect.fn("Drawings.copyVersion")(function*(id, version) {
          yield* inHouse(id, "read")
          const from = yield* summary(id)
          const row = yield* oneVersion(id, version)
          return yield* duplicate(id, `${from.title} (version)`, row.elements, row.appState)
        }, Effect.catchTag("SqlError", Effect.die)),
        search,
        putFile: Effect.fn("Drawings.putFile")(function*(id, fileId, file) {
          yield* access.drawing(id, "edit")
          if (!/^[\w-]{1,100}$/.test(fileId)) return yield* new Invalid({ message: says("This image id is not valid") })
          if (!IMAGE_TYPES.includes(file.mime)) return yield* new Invalid({ message: says("This type of image is not accepted") })
          if (file.data.length > MAX_FILE) return yield* new Invalid({ message: says("This image is too large: 20 MB at most") })
          const known = yield* sql`SELECT 1 FROM files WHERE drawing_id = ${id} AND id = ${fileId}`
          if (known.length > 0) return
          const total = yield* sql<{ size: number }>`SELECT coalesce(sum(size), 0)::float8 AS size FROM files WHERE drawing_id = ${id}`
          if ((total[0]?.size ?? 0) + file.data.length > MAX_FILES) {
            return yield* new Invalid({ message: says("The images of this drawing are too large: 300 MB at most in all") })
          }
          // Copies share the stored object, so nobody may ever be able to choose its address.
          const key = `files/${id}/${crypto.randomUUID()}`
          yield* storage.put(key, file.data, file.mime).pipe(Effect.orDie)
          const kept = yield* sql`INSERT INTO files (drawing_id, id, mime, size, storage_key)
            VALUES (${id}, ${fileId}, ${file.mime}, ${file.data.length}, ${key}) ON CONFLICT DO NOTHING RETURNING id`
          if (kept.length === 0) yield* storage.remove(key).pipe(Effect.orDie)
        }, Effect.catchTag("SqlError", Effect.die)),
        file: Effect.fn("Drawings.file")(function*(id, fileId) {
          yield* access.drawing(id, "read")
          const rows = yield* sql<{ mime: string; storageKey: string }>`SELECT mime, storage_key FROM files WHERE drawing_id = ${id} AND id = ${fileId}`
          if (rows[0] === undefined) return yield* new NotFound({ message: says("This image cannot be found") })
          return { mime: rows[0].mime, data: yield* storage.get(rows[0].storageKey).pipe(Effect.orDie) }
        }, Effect.catchTag("SqlError", Effect.die)),
        filesFor: Effect.fn("Drawings.filesFor")(function*(id, elements) {
          const ids = Array.from(fileIds(elements))
          const out = new Map<string, FileContent>()
          if (ids.length === 0) return out
          const rows = yield* sql<{ id: string; mime: string; storageKey: string }>`
            SELECT id, mime, storage_key FROM files WHERE drawing_id = ${id} AND ${sql.in("id", ids)}`
          yield* Effect.forEach(rows, (r) =>
            storage.get(r.storageKey).pipe(
              Effect.map((data) => out.set(r.id, { mime: r.mime, data })),
              Effect.catch((e) => Effect.logWarning("An image is missing from the storage", r.storageKey, e.message))
            ), { concurrency: 4, discard: true })
          return out
        }, Effect.catchTag("SqlError", Effect.die)),
        sweep: Effect.gen(function*() {
          const old = yield* sql<{ id: string }>`SELECT id FROM drawings WHERE deleted_at < now() - interval '30 days'`
          yield* removeForever(old.map((r) => r.id))
          yield* sql`DELETE FROM versions v WHERE name IS NULL AND created_at < now() - interval '90 days'
            AND id <> (SELECT id FROM versions l WHERE l.drawing_id = v.drawing_id ORDER BY created_at DESC LIMIT 1)`
        }).pipe(Effect.orDie)
      })
    })
  ).pipe(Layer.provide([DbLayer, Access.layer, Rooms.layer, Storage.layer]))
}
