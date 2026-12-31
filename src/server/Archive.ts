import { PgClient } from "@effect/sql-pg"
import { ByteSize, Clock, Data, Effect, Layer, Option, Predicate, Queue, Schema, Semaphore, Stream } from "effect"
import { HttpIncomingMessage, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { Zip, ZipDeflate, type ZipInputFile, ZipPassThrough } from "fflate"
import { crc32, inflateRaw } from "node:zlib"
import { CurrentCaller, Invalid } from "../shared/Api.ts"
import type { Element } from "../shared/Domain.ts"
import { alive, inOrder } from "../shared/elements.ts"
import { says } from "../shared/messages.ts"
import { Access } from "./Access.ts"
import { DbLayer } from "./Db.ts"
import { Drawings } from "./Drawings.ts"
import { Identity, requireUser } from "./Identity.ts"
import { Rooms } from "./Rooms.ts"
import { asCaller, sceneFile } from "./Routes.ts"

// Zip files

export class ZipError extends Data.TaggedError("ZipError")<{ readonly message: string }> {}

const SLICE = 256 * 1024
const NOTHING = new Uint8Array(0)
/** Past these the format needs its 64-bit extension, which fflate does not write. */
const MAX_WRITTEN_ENTRIES = 65_000
const MAX_WRITTEN_BYTES = 0xffff_0000

export interface ZipWriter<E, R> {
  /** Compressed entry, fed piece by piece. */
  text<E2, R2>(name: string, pieces: Stream.Stream<string, E2, R2>): Effect.Effect<void, E | E2 | ZipError, R | R2>
  /** Stored as is: images are already compressed. */
  bytes(name: string, data: Uint8Array): Effect.Effect<void, E | ZipError, R>
  readonly end: Effect.Effect<void, E | ZipError, R>
}

/** Writes a zip through `emit`, giving the event loop back between two slices. */
export const makeZip = <E, R>(emit: (chunk: Uint8Array) => Effect.Effect<void, E, R>): ZipWriter<E, R> => {
  const pending: Array<Uint8Array> = []
  let written = 0
  let entries = 0
  let failure: Error | null = null
  const zip = new Zip((error, chunk) => {
    if (error !== null) failure = error
    else pending.push(chunk)
  })
  const drain = Effect.gen(function*() {
    if (failure !== null) return yield* new ZipError({ message: says("The archive could not be written: {why}", { why: failure.message }) })
    for (const chunk of pending.splice(0)) {
      written += chunk.length
      yield* emit(chunk)
    }
    if (written > MAX_WRITTEN_BYTES || entries > MAX_WRITTEN_ENTRIES) {
      return yield* new ZipError({ message: says("The archive is over 4 GB or 65,000 files, the limit of the zip format") })
    }
    yield* Effect.yieldNow
  })
  const open = <F extends ZipInputFile>(file: F): F => {
    entries++
    zip.add(file)
    return file
  }
  const push = Effect.fnUntraced(function*(file: ZipDeflate | ZipPassThrough, data: Uint8Array) {
    for (let at = 0; at < data.length; at += SLICE) {
      file.push(data.subarray(at, at + SLICE), false)
      yield* drain
    }
  })
  const close = (file: ZipDeflate | ZipPassThrough) =>
    Effect.suspend(() => {
      file.push(NOTHING, true)
      return drain
    })
  return {
    text: Effect.fnUntraced(function*(name, pieces) {
      const file = open(new ZipDeflate(name, { level: 6 }))
      yield* Stream.runForEach(pieces, (piece) => push(file, Buffer.from(piece)))
      yield* close(file)
    }),
    bytes: Effect.fnUntraced(function*(name, data) {
      const file = open(new ZipPassThrough(name))
      yield* push(file, data)
      yield* close(file)
    }),
    end: Effect.suspend(() => {
      zip.end()
      return drain
    })
  }
}

export interface ZipEntry {
  readonly name: string
  readonly size: number
  readonly packed: number
  readonly method: number
  readonly crc: number
  readonly at: number
}

const entryName = (raw: Uint8Array): string => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(raw)
  } catch {
    return new TextDecoder("latin1").decode(raw)
  }
}

/**
 * Lists a zip from its central directory. Reading the local headers in order, as
 * a streaming reader does, has to guess where an entry of unknown length ends.
 */
export const openZip = (
  bytes: Uint8Array,
  limits: { readonly entries: number; readonly total: number }
): Effect.Effect<ReadonlyArray<ZipEntry>, ZipError> =>
  Effect.suspend(() => {
    const refuse = (message: string) => Effect.fail(new ZipError({ message }))
    const damaged = refuse(says("This zip archive cannot be read or is damaged"))
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let end = bytes.length - 22
    const lowest = Math.max(0, end - 0xffff)
    while (end >= lowest && view.getUint32(end, true) !== 0x06054b50) end--
    if (end < lowest) return damaged
    const count = view.getUint16(end + 10, true)
    let at = view.getUint32(end + 16, true)
    if (count === 0xffff || at === 0xffffffff) return refuse(says("Zip archives over 4 GB are not accepted"))
    if (count > limits.entries) return refuse(says("Too many files in the archive: {n} at most", { n: limits.entries }))
    const out: Array<ZipEntry> = []
    let total = 0
    for (let i = 0; i < count; i++) {
      if (at + 46 > end || view.getUint32(at, true) !== 0x02014b50) return damaged
      const nameLength = view.getUint16(at + 28, true)
      if (at + 46 + nameLength > end) return damaged
      const entry: ZipEntry = {
        name: entryName(bytes.subarray(at + 46, at + 46 + nameLength)),
        method: view.getUint16(at + 10, true),
        crc: view.getUint32(at + 16, true),
        packed: view.getUint32(at + 20, true),
        size: view.getUint32(at + 24, true),
        at: view.getUint32(at + 42, true)
      }
      if ((view.getUint16(at + 8, true) & 1) === 1) return refuse(says("Archives protected with a password are not accepted"))
      if (entry.method !== 0 && entry.method !== 8) return refuse(says("This archive uses an unknown compression"))
      total += entry.size
      if (total > limits.total) return refuse(says("The archive is too large once opened: {n} MB at most", { n: Math.floor(limits.total / 1_000_000) }))
      out.push(entry)
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
    }
    return Effect.succeed(out)
  })

/**
 * Content of one entry. The size announced by the directory is a hard cap while
 * inflating, so the total checked by `openZip` cannot be exceeded by a lie.
 */
export const readEntry = (bytes: Uint8Array, entry: ZipEntry): Effect.Effect<Uint8Array, ZipError> => {
  const damaged = new ZipError({ message: says("Damaged file in the archive: {name}", { name: entry.name }) })
  return Effect.suspend(() => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (entry.at + 30 > bytes.length || view.getUint32(entry.at, true) !== 0x04034b50) return Effect.fail(damaged)
    const from = entry.at + 30 + view.getUint16(entry.at + 26, true) + view.getUint16(entry.at + 28, true)
    if (from + entry.packed > bytes.length) return Effect.fail(damaged)
    const packed = bytes.subarray(from, from + entry.packed)
    if (entry.method === 0) return Effect.succeed(packed)
    // The native inflate runs on the thread pool and stops at the cap.
    return Effect.callback<Uint8Array, ZipError>((resume) => {
      inflateRaw(packed, { maxOutputLength: Math.max(1, entry.size) }, (error, data) =>
        resume(error === null ? Effect.succeed(data) : Effect.fail(damaged)))
    })
  }).pipe(
    Effect.filterOrFail((data) => data.length === entry.size && crc32(data) === entry.crc, () => damaged)
  )
}

// Elements

export const nonce = (): number => Math.floor(Math.random() * 2 ** 31)

/** An element of a file written by any version of Excalidraw, or by hand. */
export const LooseElement = Schema.StructWithRest(
  Schema.Struct({ type: Schema.String.check(Schema.isMinLength(1)), x: Schema.Finite, y: Schema.Finite }),
  [Schema.Record(Schema.String, Schema.Unknown)]
)
export type LooseElement = typeof LooseElement.Type

const number = (v: unknown, fallback: number): number => (Predicate.isNumber(v) && Number.isFinite(v) ? v : fallback)

/** Fills what the merge and the editor need. Deleted elements and repeated ids are dropped. */
export const repairElements = (loose: ReadonlyArray<LooseElement>, now: number): Array<Element> => {
  const seen = new Set<string>()
  const out: Array<Element> = []
  for (const e of loose) {
    if (e["isDeleted"] === true) continue
    const id = Predicate.isString(e["id"]) && e["id"].length > 0 && e["id"].length <= 100 ? e["id"] : crypto.randomUUID()
    if (seen.has(id)) continue
    seen.add(id)
    out.push({
      ...e,
      id,
      width: number(e["width"], 0),
      height: number(e["height"], 0),
      version: Math.max(1, Math.floor(number(e["version"], 1))),
      versionNonce: number(e["versionNonce"], nonce()),
      seed: number(e["seed"], nonce()),
      updated: number(e["updated"], now),
      isDeleted: false
    })
  }
  return inOrder(out)
}

// Files

const SceneFile = Schema.fromJsonString(Schema.Struct({
  type: Schema.optional(Schema.Literal("excalidraw")),
  elements: Schema.Array(LooseElement),
  appState: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
  files: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Struct({ dataURL: Schema.String }))))
}))
const Items = Schema.Array(Schema.Record(Schema.String, Schema.Unknown))
const LibraryFile = Schema.fromJsonString(Schema.Struct({
  type: Schema.Literal("excalidrawlib"),
  libraryItems: Schema.optional(Schema.Array(Schema.Struct({ name: Schema.optional(Schema.NullOr(Schema.String)), elements: Items }))),
  /** First version of the format: a list of groups without names. */
  library: Schema.optional(Schema.Array(Items))
}))
const decodeScene = Schema.decodeEffect(SceneFile)
const decodeLibrary = Schema.decodeEffect(LibraryFile)

/** Postgres refuses the null character in text and in json. */
const withoutNull = (json: string): string =>
  json.includes("\\u0000") ? json.replace(/\\(u0000|.)/g, (all, c: string) => (c === "u0000" ? "" : all)) : json

const dataUrl = (url: string): { readonly mime: string; readonly data: Uint8Array } | null => {
  const comma = url.indexOf(",")
  const head = /^data:([\w.+-]+\/[\w.+-]+)((?:;[\w=.+-]+)*)$/.exec(url.slice(0, comma))
  if (comma < 0 || head === null) return null
  const body = url.slice(comma + 1)
  if (head[2]!.endsWith(";base64")) return { mime: head[1]!, data: new Uint8Array(Buffer.from(body, "base64")) }
  try {
    return { mime: head[1]!, data: new TextEncoder().encode(decodeURIComponent(body)) }
  } catch {
    return null
  }
}

/** A name every file system accepts, never used twice in the same folder. */
export const uniqueNames = () => {
  const used = new Set<string>()
  return (wanted: string, extension = ""): string => {
    const clean = wanted.normalize("NFC").replace(/[<>:"/\\|?*\p{Cc}]/gu, "-").slice(0, 120).replace(/[. ]+$/, "").replace(/^[. ]+/, "")
    const base = clean === "" ? "Untitled" : /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(clean) ? `${clean}_` : clean
    let name = `${base}${extension}`
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${n})${extension}`
    used.add(name.toLowerCase())
    return name
  }
}

const MAX_BODY = 200 * 1024 * 1024
const LIMITS = { entries: 5000, total: 500 * 1000 * 1000 }

/** Folder and file of an entry, or null when the path tries to leave the archive. */
const place = (name: string): { readonly folder: string; readonly file: string } | null => {
  const path = name.replaceAll("\\", "/").normalize("NFC")
  const parts = path.split("/")
  if (path.startsWith("/") || /^[a-z]:/i.test(path) || /\p{Cc}/u.test(path) || parts.includes("..")) return null
  const kept = parts.filter((p) => p !== "" && p !== ".")
  return { folder: kept.slice(0, -1).join(" / "), file: kept.at(-1) ?? "" }
}
const splitName = (file: string) => {
  const dot = file.lastIndexOf(".")
  const title = (dot > 0 ? file.slice(0, dot) : file).trim().slice(0, 200).trim()
  return { title: title === "" ? "Untitled" : title, extension: dot > 0 ? file.slice(dot + 1).toLowerCase() : "" }
}

export const ArchiveRoutes = HttpRouter.addAll(Effect.gen(function*() {
  const sql = yield* PgClient.PgClient
  const access = yield* Access
  const drawings = yield* Drawings
  const rooms = yield* Rooms
  const guarded = yield* asCaller
  // Each import may hold a few hundred megabytes for a moment.
  const turns = yield* Semaphore.make(2)

  const exported = Effect.gen(function*() {
    const user = yield* requireUser()
    const visible = yield* drawings.list({})
    const foreign = new Set(
      (yield* sql<{ id: string }>`SELECT id FROM collections WHERE personal_of IS NOT NULL AND personal_of <> ${user.id}`.pipe(Effect.orDie))
        .map((r) => r.id)
    )
    const folderName = uniqueNames()
    const folders = new Map<string, { readonly path: string; readonly fileName: ReturnType<typeof uniqueNames> }>()
    // The rights were checked above: what follows runs while the answer is sent.
    return Stream.callback<Uint8Array, ZipError>(Effect.fnUntraced(function*(queue) {
      const zip = makeZip((chunk) => Effect.asVoid(Queue.offer(queue, chunk)))
      yield* Effect.gen(function*() {
        for (const d of visible) {
          yield* rooms.flush(d.id)
          const rows = yield* sql<{ elements: Array<Element>; appState: Record<string, unknown> }>`
            SELECT elements, app_state FROM drawings WHERE id = ${d.id}`.pipe(Effect.orDie)
          const row = rows[0]
          if (row === undefined) continue
          const shared = foreign.has(d.collectionId)
          const key = shared ? "" : d.collectionId
          let folder = folders.get(key)
          if (folder === undefined) {
            folder = { path: folderName(shared ? says("Shared with me") : d.collectionName), fileName: uniqueNames() }
            folders.set(key, folder)
          }
          const elements = alive(row.elements)
          const file = sceneFile(elements, row.appState, yield* drawings.filesFor(d.id, elements))
          yield* zip.text(`${folder.path}/${folder.fileName(d.title, ".excalidraw")}`, Stream.make(file))
        }
        yield* zip.end
        yield* Queue.end(queue)
      }).pipe(Effect.catch((error) => Queue.fail(queue, error)))
    }), { bufferSize: 16, strategy: "suspend" })
  })

  const importer = Effect.fnUntraced(function*(root: string | undefined) {
    const user = yield* requireUser("write")
    const { key } = yield* CurrentCaller
    const done = { drawings: 0, libraries: 0, collections: 0, skipped: [] as Array<{ name: string; reason: string }> }
    const homes = new Map<string, string | undefined>([["", root]])

    /** The collection a folder goes to: one of the same name the caller may fill, or a new one. */
    const home = Effect.fnUntraced(function*(folder: string) {
      if (homes.has(folder)) return homes.get(folder)
      const name = folder.slice(0, 200).trim() || "Untitled"
      const same = yield* sql<{ id: string }>`SELECT id FROM collections WHERE name = ${name}
        AND (personal_of IS NULL OR personal_of = ${user.id}) ORDER BY personal_of IS NULL, created_at`.pipe(Effect.orDie)
      let id = root
      let found = false
      for (const candidate of same) {
        if (Option.isNone(yield* Effect.option(access.collection(candidate.id, "edit")))) continue
        id = candidate.id
        found = true
        break
      }
      if (!found && user.role !== "read" && (key === null || key.collectionId === null)) {
        const made = crypto.randomUUID()
        yield* sql.withTransaction(Effect.gen(function*() {
          yield* sql`INSERT INTO collections (id, name, team_access, created_by) VALUES (${made}, ${name}, NULL, ${user.id})`
          yield* sql`INSERT INTO collection_members (collection_id, user_id, access) VALUES (${made}, ${user.id}, 'manage')`
        })).pipe(Effect.orDie)
        done.collections++
        id = made
      }
      homes.set(folder, id)
      return id
    })

    const unreadable = () => new Invalid({ message: says("This file is not a readable Excalidraw drawing") })

    const scene = Effect.fnUntraced(function*(name: string, title: string, folder: string, text: string) {
      const file = yield* decodeScene(withoutNull(text)).pipe(Effect.mapError(unreadable))
      const elements = repairElements(file.elements, yield* Clock.currentTimeMillis)
      const made = yield* drawings.create({ title, elements, appState: file.appState ?? {}, collectionId: yield* home(folder) })
      done.drawings++
      const wanted = new Set(elements.map((e) => e["fileId"]))
      for (const [id, { dataURL }] of Object.entries(file.files ?? {})) {
        if (!wanted.has(id)) continue
        const image = dataUrl(dataURL)
        yield* (image === null ? Effect.fail(new Invalid({ message: says("This image cannot be read") })) : drawings.putFile(made.id, id, image)).pipe(
          Effect.catch((e) => Effect.sync(() => done.skipped.push({ name: `${name}, image ${id.slice(0, 100)}`, reason: e.message })))
        )
      }
    })

    const library = Effect.fnUntraced(function*(title: string, text: string) {
      const file = yield* decodeLibrary(withoutNull(text)).pipe(
        Effect.mapError(() => new Invalid({ message: says("This file is not a readable Excalidraw library") }))
      )
      const items = [
        ...(file.libraryItems ?? []).map((i) => ({ name: i.name ?? "", elements: i.elements })),
        ...(file.library ?? []).map((elements) => ({ name: "", elements }))
      ].filter((i) => i.elements.length > 0)
      if (items.length === 0) return yield* new Invalid({ message: says("This library is empty") })
      const id = crypto.randomUUID()
      yield* sql.withTransaction(Effect.gen(function*() {
        yield* sql`INSERT INTO libraries (id, owner_id, name) VALUES (${id}, ${user.id}, ${title})`
        for (const item of items) {
          yield* sql`INSERT INTO library_items (id, library_id, name, elements, created_at)
            VALUES (${crypto.randomUUID()}, ${id}, ${item.name.slice(0, 200)}, ${sql.json(item.elements)}, clock_timestamp())`
        }
      })).pipe(Effect.orDie)
      done.libraries++
    })

    const one = (name: string, folder: string, file: string, read: Effect.Effect<Uint8Array, ZipError>) =>
      Effect.gen(function*() {
        const { extension, title } = splitName(file)
        if (!["excalidraw", "json", "excalidrawlib"].includes(extension)) {
          return yield* new Invalid({ message: says("This type of file is not accepted") })
        }
        const text = new TextDecoder().decode(yield* read)
        yield* extension === "excalidrawlib" ? library(title, text) : scene(name, title, folder, text)
      }).pipe(
        Effect.catch((e) => Effect.sync(() => done.skipped.push({ name: name.slice(0, 300), reason: e.message }))),
        Effect.andThen(Effect.yieldNow)
      )

    return { done, one }
  })

  const imported = Effect.gen(function*() {
    const request = yield* HttpServerRequest.HttpServerRequest
    const query = new URL(request.url, "http://local").searchParams
    const root = query.get("collectionId") ?? undefined
    yield* requireUser("write")
    if (root !== undefined) {
      if (!/^[0-9a-f-]{36}$/i.test(root)) return yield* new Invalid({ message: says("Unknown collection") })
      yield* access.collection(root, "edit")
    }
    const tooBig = new Invalid({ message: says("This file cannot be read or is too large: 200 MB at most") })
    if (Number(request.headers["content-length"] ?? 0) > MAX_BODY) return yield* tooBig
    const body = new Uint8Array(
      yield* request.arrayBuffer.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_BODY)),
        Effect.mapError(() => tooBig)
      )
    )
    const name = place(query.get("name") ?? "")?.file ?? ""
    const { done, one } = yield* importer(root)
    if (splitName(name).extension === "zip") {
      const entries = yield* openZip(body, LIMITS).pipe(Effect.mapError((e) => new Invalid({ message: e.message })))
      for (const entry of entries) {
        const at = place(entry.name)
        if (at === null) {
          done.skipped.push({ name: entry.name.slice(0, 300), reason: says("Path refused") })
          continue
        }
        // Folders themselves, and what macOS adds to its archives.
        if (/[/\\]$/.test(entry.name) || at.file.startsWith(".") || at.folder.split(" / ")[0] === "__MACOSX") continue
        yield* one(entry.name, at.folder, at.file, readEntry(body, entry))
      }
    } else {
      yield* one(name, "", name, Effect.succeed(body))
    }
    return HttpServerResponse.jsonUnsafe(done)
  })

  return [
    HttpRouter.route("GET", "/api/v1/export.zip", guarded(Effect.gen(function*() {
      const day = new Date(yield* Clock.currentTimeMillis).toISOString().slice(0, 10)
      return HttpServerResponse.stream(yield* exported, {
        contentType: "application/zip",
        headers: { "content-disposition": `attachment; filename="obstilidraw-${day}.zip"`, "cache-control": "private, no-store" }
      })
    }))),
    HttpRouter.route("POST", "/api/v1/import", guarded(turns.withPermit(imported)))
  ]
})).pipe(Layer.provide([DbLayer, Access.layer, Drawings.layer, Rooms.layer, Identity.layer]))
