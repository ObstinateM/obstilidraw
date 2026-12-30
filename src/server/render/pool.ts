import { Data, Effect, FileSystem, Pool } from "effect"
import { type ChildProcess, fork } from "node:child_process"
import { fileURLToPath } from "node:url"
import type { Done, Job } from "./worker.ts"

export class RenderFailed extends Data.TaggedError("RenderFailed")<{ readonly reason: "refused" | "crashed" | "timeout" }> {}

const SCRIPT = fileURLToPath(new URL("./worker.ts", import.meta.url))
const TIMEOUT = "15 seconds"
/** In kilobytes. Linux only: elsewhere the shell refuses it and the process runs without. */
const MEMORY = 1_500_000

const spawn = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const folder = yield* fs.makeTempDirectoryScoped({ prefix: "obstilidraw-render-" })
  return yield* Effect.acquireRelease(
    // The process reads what strangers draw and has no use for the secrets of the server.
    Effect.sync(() =>
      fork(SCRIPT, [], {
        serialization: "advanced",
        env: { TMPDIR: folder },
        execPath: "/bin/sh",
        execArgv: ["-c", `ulimit -d ${MEMORY} 2>/dev/null; exec "$0" "$@"`, process.execPath],
        stdio: ["ignore", "ignore", "ignore", "ipc"]
      })
        // Without a listener, an error between two jobs would be thrown in the server.
        .on("error", () => {})
    ),
    (child) => Effect.sync(() => child.kill("SIGKILL"))
  )
})

let jobs = 0
const ask = (child: ChildProcess, job: Omit<Job, "id">): Effect.Effect<Uint8Array, RenderFailed> =>
  Effect.callback<Uint8Array, RenderFailed>((resume) => {
    const id = ++jobs
    const stop = () => {
      child.off("message", onMessage).off("exit", onCrash).off("error", onCrash)
    }
    const finish = (result: Effect.Effect<Uint8Array, RenderFailed>) => {
      stop()
      resume(result)
    }
    const fail = (reason: "refused" | "crashed") => finish(Effect.fail(new RenderFailed({ reason })))
    const onMessage = (done: Done) => {
      if (done.id !== id) return
      if (done.data === null) fail("refused")
      else finish(Effect.succeed(new Uint8Array(done.data)))
    }
    const onCrash = () => fail("crashed")
    child.on("message", onMessage).on("exit", onCrash).on("error", onCrash)
    if (child.connected) child.send({ ...job, id } satisfies Job, (e) => e !== null && onCrash())
    else onCrash()
    return Effect.sync(stop)
  }).pipe(
    Effect.timeoutOrElse({ duration: TIMEOUT, orElse: () => Effect.fail(new RenderFailed({ reason: "timeout" })) })
  )

/**
 * Drawings are laid out and painted in separate processes. A hostile one can keep a processor
 * busy for minutes, ask for gigabytes, or make resvg abort: none of that may touch the server.
 * The processes start on demand and stop when idle.
 */
export const makePool = Effect.gen(function*() {
  const pool = yield* Pool.makeWithTTL({ acquire: spawn, min: 0, max: 2, timeToLive: "10 minutes" })
  return (job: Omit<Job, "id">): Effect.Effect<Uint8Array, RenderFailed> =>
    Effect.scoped(Effect.gen(function*() {
      const child = yield* Pool.get(pool).pipe(Effect.orDie)
      return yield* ask(child, job).pipe(
        Effect.onError(() => Pool.invalidate(pool, child))
      )
    }))
})
