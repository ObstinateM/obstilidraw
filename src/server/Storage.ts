import { AwsClient } from "aws4fetch"
import { Context, Data, Effect, FileSystem, Layer, Path, Redacted } from "effect"
import { says } from "../shared/messages.ts"
import { AppConfig } from "./Config.ts"

export class StorageError extends Data.TaggedError("StorageError")<{ readonly message: string; readonly cause?: unknown }> {}

export interface Stored {
  readonly key: string
  readonly size: number
  readonly at: Date
}

/** Images and backups, on S3 or on a local folder. */
export class Storage extends Context.Service<Storage, {
  readonly label: string
  put(key: string, body: Uint8Array, mime: string): Effect.Effect<void, StorageError>
  get(key: string): Effect.Effect<Uint8Array, StorageError>
  remove(key: string): Effect.Effect<void, StorageError>
  list(prefix: string): Effect.Effect<ReadonlyArray<Stored>, StorageError>
}>()("obstilidraw/Storage") {
  static readonly layer = Layer.effect(
    Storage,
    Effect.gen(function*() {
      const { storage } = yield* AppConfig
      if (storage.kind === "disk") return yield* disk(storage.path)

      const client = new AwsClient({
        accessKeyId: storage.accessKeyId,
        secretAccessKey: Redacted.value(storage.secretAccessKey),
        region: storage.region,
        service: "s3",
        retries: 3
      })
      const root = `${storage.endpoint}/${storage.bucket}`
      const path = (key: string) => key.split("/").map(encodeURIComponent).join("/")
      const call = (url: string, init: RequestInit) =>
        Effect.tryPromise({
          try: () => client.fetch(url, { ...init, signal: AbortSignal.timeout(60_000) }),
          catch: (cause) => new StorageError({ message: says("The S3 storage does not answer"), cause })
        }).pipe(
          Effect.flatMap((res) =>
            res.ok
              ? Effect.succeed(res)
              : Effect.promise(() => res.text().catch(() => "")).pipe(
                Effect.flatMap((body) => {
                  const code = /<Code>([^<]+)/.exec(body)?.[1] ?? ""
                  return Effect.fail(new StorageError({ message: says("The S3 storage answered {status}", { status: `${res.status} ${code}`.trim() }) }))
                })
              )
          )
        )

      return Storage.of({
        label: says("S3, bucket {name}", { name: storage.bucket }),
        put: (key, body, mime) =>
          call(`${root}/${path(key)}`, { method: "PUT", body: body as BodyInit, headers: { "content-type": mime } }).pipe(Effect.asVoid),
        get: (key) =>
          call(`${root}/${path(key)}`, { method: "GET" }).pipe(
            Effect.flatMap((res) => Effect.promise(() => res.arrayBuffer())),
            Effect.map((b) => new Uint8Array(b))
          ),
        remove: (key) => call(`${root}/${path(key)}`, { method: "DELETE" }).pipe(Effect.asVoid),
        list: Effect.fnUntraced(function*(prefix: string) {
          const out: Array<Stored> = []
          let next: string | undefined
          do {
            const q = new URLSearchParams({ "list-type": "2", prefix, ...(next ? { "continuation-token": next } : {}) })
            const xml: string = yield* call(`${root}?${q}`, { method: "GET" }).pipe(
              Effect.flatMap((res) => Effect.promise(() => res.text()))
            )
            for (const [, item = ""] of xml.matchAll(/<Contents>(.*?)<\/Contents>/gs)) {
              const field = (name: string) => new RegExp(`<${name}>([^<]*)`).exec(item)?.[1] ?? ""
              out.push({ key: field("Key"), size: Number(field("Size")), at: new Date(field("LastModified")) })
            }
            next = /<NextContinuationToken>([^<]+)/.exec(xml)?.[1]
          } while (next)
          return out
        })
      })
    })
  )
}

const disk = Effect.fnUntraced(function*(root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const fail = (cause: unknown) => new StorageError({ message: says("The data folder cannot be read"), cause })
  const at = (key: string) => path.join(root, ...key.split("/"))
  return Storage.of({
    label: says("Folder {path}", { path: root }),
    put: (key, body) =>
      fs.makeDirectory(path.dirname(at(key)), { recursive: true }).pipe(
        Effect.andThen(fs.writeFile(at(key), body)),
        Effect.mapError(fail)
      ),
    get: (key) => fs.readFile(at(key)).pipe(Effect.mapError(fail)),
    remove: (key) => fs.remove(at(key), { force: true }).pipe(Effect.mapError(fail)),
    list: Effect.fnUntraced(function*(prefix: string) {
      const folder = at(prefix.replace(/\/$/, ""))
      if (!(yield* fs.exists(folder).pipe(Effect.mapError(fail)))) return []
      const names = yield* fs.readDirectory(folder, { recursive: true }).pipe(Effect.mapError(fail))
      const out: Array<Stored> = []
      for (const name of names) {
        const info = yield* fs.stat(path.join(folder, name)).pipe(Effect.mapError(fail))
        if (info.type !== "File") continue
        out.push({
          key: `${prefix.replace(/\/$/, "")}/${name}`,
          size: Number(info.size),
          at: info.mtime._tag === "Some" ? info.mtime.value : new Date(0)
        })
      }
      return out
    })
  })
})
