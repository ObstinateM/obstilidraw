import { Cause, Effect, Exit } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { Api } from "../shared/Api.ts"
import { heard, t } from "./i18n.ts"

/** The share link this tab was opened with. It goes along with every call. */
let link: string | null = null
export const setLink = (token: string | null) => {
  link = token
}
export const currentLink = () => link

export class ApiError extends Error {
  readonly kind: "NotFound" | "Forbidden" | "Unauthorized" | "Invalid" | "Upstream" | "Offline" | "Unknown"
  constructor(kind: ApiError["kind"], message: string) {
    super(message)
    this.kind = kind
  }
}

export const api = Effect.runSync(
  HttpApiClient.make(Api, {
    transformClient: HttpClient.mapRequest((request) =>
      link === null ? request : HttpClientRequest.setHeader(request, "x-obstilidraw-link", link)
    )
  }).pipe(Effect.provide(FetchHttpClient.layer))
)

/**
 * The screen shows a change before the server has it. Without `keepalive`, closing or reloading the page right
 * after would cancel the call, and lose what looked done. Browsers refuse it above 64 KiB on the way at once.
 */
const lasting: typeof fetch = (input, init) => {
  const body = init?.body
  const size = body == null ? 0 : typeof body === "string" ? body.length : body instanceof Uint8Array ? body.byteLength : Number.POSITIVE_INFINITY
  return fetch(input, (init?.method ?? "GET") !== "GET" && size < 8_000 ? { ...init, keepalive: true } : init)
}

const KINDS = ["NotFound", "Forbidden", "Unauthorized", "Invalid", "Upstream"] as const

/** Runs a call and turns every failure into an ApiError whose message can be shown as is. */
export const run = async <A, E>(effect: Effect.Effect<A, E>): Promise<A> => {
  const exit = await Effect.runPromiseExit(Effect.provideService(effect, FetchHttpClient.Fetch, lasting))
  if (Exit.isSuccess(exit)) return exit.value
  const error = Cause.squash(exit.cause) as { _tag?: string; message?: string; reason?: { _tag?: string } }
  const kind = KINDS.find((k) => k === error._tag)
  if (kind !== undefined) throw new ApiError(kind, heard(error.message ?? ""))
  if (!navigator.onLine || error.reason?._tag === "TransportError") {
    throw new ApiError("Offline", t("The server cannot be reached. Check your connection."))
  }
  console.error(error)
  throw new ApiError("Unknown", t("Something went wrong. Try again in a moment."))
}

/** Address of a binary route, with the share link when there is one. */
export const urlOf = (path: string, query: Readonly<Record<string, string | number | undefined>> = {}): string => {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value))
  if (link !== null) params.set("link", link)
  const text = params.toString()
  return `/api/v1${path}${text === "" ? "" : `?${text}`}`
}

/** For the routes that carry bytes or live outside the typed API. */
export const raw = async (path: string, init: RequestInit = {}): Promise<Response> => {
  let response: Response
  try {
    response = await lasting(path, init)
  } catch {
    throw new ApiError("Offline", t("The server cannot be reached. Check your connection."))
  }
  if (response.ok) return response
  const body = (await response.json().catch(() => ({}))) as { _tag?: string; message?: string }
  throw new ApiError(KINDS.find((k) => k === body._tag) ?? "Unknown", body.message === undefined ? t("Something went wrong. Try again in a moment.") : heard(body.message))
}
