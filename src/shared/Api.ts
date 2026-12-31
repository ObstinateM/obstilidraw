import { Context, Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSchema, OpenApi } from "effect/http-api"
import * as D from "./Domain.ts"

export class NotFound extends Schema.TaggedError<NotFound, { readonly brand: unique symbol }>()("NotFound", { message: Schema.String }, { httpApiStatus: 404 }) {}
export class Forbidden extends Schema.TaggedError<Forbidden, { readonly brand: unique symbol }>()("Forbidden", { message: Schema.String }, { httpApiStatus: 403 }) {}
export class Unauthorized extends Schema.TaggedError<Unauthorized, { readonly brand: unique symbol }>()("Unauthorized", { message: Schema.String }, { httpApiStatus: 401 }) {}
export class Invalid extends Schema.TaggedError<Invalid, { readonly brand: unique symbol }>()("Invalid", { message: Schema.String }, { httpApiStatus: 422 }) {}
export class Upstream extends Schema.TaggedError<Upstream, { readonly brand: unique symbol }>()("Upstream", { message: Schema.String }, { httpApiStatus: 502 }) {}

const Failures = [NotFound, Forbidden, Unauthorized, Invalid]

/** Who is calling: a signed-in user, an API key acting for one, or the holder of a share link. */
export interface Caller {
  readonly user: D.User | null
  readonly key: { readonly write: boolean; readonly collectionId: string | null } | null
  readonly link: { readonly token: string; readonly unlocked: (id: string, passwordHash: string) => boolean } | null
}
export class CurrentCaller extends Context.Service<CurrentCaller, Caller>()("obstilidraw/CurrentCaller") {}

/** Reads the session cookie, the bearer key and the share link. Never rejects: each endpoint asks for what it needs. */
export class Identify extends HttpApiMiddleware.Service<Identify, { provides: CurrentCaller }>()("obstilidraw/Identify", {
  error: Unauthorized
}) {}

const id = { id: D.Id }
const NoContent = HttpApiSchema.NoContent

const system = HttpApiGroup.make("system").add(
  HttpApiEndpoint.get("health", "/health", { success: Schema.Struct({ status: Schema.Literal("ok"), version: Schema.String }) }),
  HttpApiEndpoint.get("me", "/me", { success: D.Me }).middleware(Identify)
)

const drawings = HttpApiGroup.make("drawings").add(
  HttpApiEndpoint.get("list", "/drawings", {
    query: { collectionId: Schema.optional(Schema.String), trash: Schema.optional(Schema.Literal("1")), recent: Schema.optional(Schema.Literal("1")) },
    success: Schema.Array(D.DrawingSummary),
    error: Failures
  }),
  HttpApiEndpoint.post("create", "/drawings", {
    payload: Schema.Struct({
      id: Schema.optional(D.Id),
      title: D.Name,
      collectionId: Schema.optional(D.Id),
      elements: Schema.optional(D.Elements),
      appState: Schema.optional(D.AppState)
    }),
    success: D.DrawingSummary,
    error: Failures
  }),
  HttpApiEndpoint.get("get", "/drawings/:id", { params: id, success: D.Drawing, error: Failures }),
  HttpApiEndpoint.patch("update", "/drawings/:id", {
    params: id,
    payload: Schema.Struct({ title: Schema.optional(D.Name), collectionId: Schema.optional(D.Id) }),
    success: D.DrawingSummary,
    error: Failures
  }),
  HttpApiEndpoint.patch("elements", "/drawings/:id/elements", {
    params: id,
    payload: Schema.Struct({ elements: D.Elements }),
    success: Schema.Struct({ accepted: Schema.Finite, rev: Schema.Finite }),
    error: Failures
  }),
  HttpApiEndpoint.put("deck", "/drawings/:id/deck", { params: id, payload: D.Deck, success: D.Deck, error: Failures }),
  HttpApiEndpoint.post("copy", "/drawings/:id/copy", { params: id, success: D.DrawingSummary, error: Failures }),
  HttpApiEndpoint.delete("trash", "/drawings/:id", { params: id, success: NoContent, error: Failures }),
  HttpApiEndpoint.post("untrash", "/drawings/:id/restore", { params: id, success: NoContent, error: Failures }),
  HttpApiEndpoint.delete("destroy", "/drawings/:id/forever", { params: id, success: NoContent, error: Failures }),
  HttpApiEndpoint.delete("emptyTrash", "/trash", { success: Schema.Struct({ deleted: Schema.Finite }), error: Failures }),
  HttpApiEndpoint.get("versions", "/drawings/:id/versions", { params: id, success: Schema.Array(D.VersionSummary), error: Failures }),
  HttpApiEndpoint.post("nameVersion", "/drawings/:id/versions", {
    params: id,
    payload: Schema.Struct({ name: D.Name }),
    success: D.VersionSummary,
    error: Failures
  }),
  HttpApiEndpoint.get("version", "/drawings/:id/versions/:version", {
    params: { ...id, version: D.Id },
    success: D.Version,
    error: Failures
  }),
  HttpApiEndpoint.patch("renameVersion", "/drawings/:id/versions/:version", {
    params: { ...id, version: D.Id },
    payload: Schema.Struct({ name: D.Name }),
    success: NoContent,
    error: Failures
  }),
  HttpApiEndpoint.post("restoreVersion", "/drawings/:id/versions/:version/restore", {
    params: { ...id, version: D.Id },
    success: Schema.Struct({ rev: Schema.Finite }),
    error: Failures
  }),
  HttpApiEndpoint.post("copyVersion", "/drawings/:id/versions/:version/copy", {
    params: { ...id, version: D.Id },
    success: D.DrawingSummary,
    error: Failures
  }),
  HttpApiEndpoint.get("search", "/search", {
    query: {
      q: Schema.String,
      where: Schema.optional(Schema.Literals(["title", "text", "comment"])),
      collectionId: Schema.optional(Schema.String),
      userId: Schema.optional(Schema.String),
      days: Schema.optional(Schema.FiniteFromString)
    },
    success: Schema.Array(D.SearchHit),
    error: Failures
  })
).middleware(Identify)

const collections = HttpApiGroup.make("collections").add(
  HttpApiEndpoint.get("list", "/collections", { success: Schema.Array(D.Collection), error: Failures }),
  HttpApiEndpoint.post("create", "/collections", {
    /** Without a workspace, it goes to the one of the caller. */
    payload: Schema.Struct({ name: D.Name, workspaceId: Schema.optional(D.Id) }),
    success: D.Collection,
    error: Failures
  }),
  HttpApiEndpoint.patch("update", "/collections/:id", {
    params: id,
    payload: Schema.Struct({ name: D.Name }),
    success: NoContent,
    error: Failures
  }),
  HttpApiEndpoint.delete("remove", "/collections/:id", { params: id, success: NoContent, error: Failures })
).middleware(Identify)

/** A workspace has the id of the person it belongs to. */
const workspaces = HttpApiGroup.make("workspaces").add(
  HttpApiEndpoint.get("list", "/workspaces", { success: Schema.Array(D.Workspace), error: Failures }),
  /** A shared workspace, with a first collection. The caller manages it. */
  HttpApiEndpoint.post("create", "/workspaces", { payload: Schema.Struct({ name: D.Name }), success: D.Workspace, error: Failures }),
  HttpApiEndpoint.patch("rename", "/workspaces/:id", { params: id, payload: Schema.Struct({ name: D.Name }), success: NoContent, error: Failures }),
  /** Only once it holds no drawing. */
  HttpApiEndpoint.delete("remove", "/workspaces/:id", { params: id, success: NoContent, error: Failures }),
  HttpApiEndpoint.get("members", "/workspaces/:id/members", { params: id, success: Schema.Array(D.Member), error: Failures }),
  HttpApiEndpoint.post("invite", "/workspaces/:id/members", {
    params: id,
    payload: Schema.Struct({ email: Schema.String, access: D.LinkAccess }),
    success: Schema.Struct({ invite: Schema.NullOr(D.Invite) }),
    error: Failures
  }),
  HttpApiEndpoint.put("setMember", "/workspaces/:id/members/:user", {
    params: { ...id, user: D.Id },
    payload: Schema.Struct({ access: D.Access }),
    success: NoContent,
    error: Failures
  }),
  HttpApiEndpoint.delete("removeMember", "/workspaces/:id/members/:user", {
    params: { ...id, user: D.Id },
    success: NoContent,
    error: Failures
  })
).middleware(Identify)

const sharing = HttpApiGroup.make("sharing").add(
  HttpApiEndpoint.get("members", "/drawings/:id/members", { params: id, success: Schema.Array(D.Member), error: Failures }),
  HttpApiEndpoint.post("invite", "/drawings/:id/members", {
    params: id,
    payload: Schema.Struct({ email: Schema.String, access: D.LinkAccess }),
    success: Schema.Struct({ invite: Schema.NullOr(D.Invite) }),
    error: Failures
  }),
  HttpApiEndpoint.put("setMember", "/drawings/:id/members/:user", {
    params: { ...id, user: D.Id },
    payload: Schema.Struct({ access: Schema.Literals(["read", "comment", "edit", "manage"]) }),
    success: NoContent,
    error: Failures
  }),
  HttpApiEndpoint.delete("removeMember", "/drawings/:id/members/:user", {
    params: { ...id, user: D.Id },
    success: NoContent,
    error: Failures
  }),
  HttpApiEndpoint.get("link", "/drawings/:id/link", { params: id, success: Schema.NullOr(D.ShareLink), error: Failures }),
  HttpApiEndpoint.put("setLink", "/drawings/:id/link", {
    params: id,
    payload: Schema.Struct({
      access: D.LinkAccess,
      guestComments: Schema.Boolean,
      expiresAt: Schema.NullOr(Schema.DateFromString),
      /** Absent: unchanged. null: removed. */
      password: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(200))))
    }),
    success: D.ShareLink,
    error: Failures
  }),
  HttpApiEndpoint.delete("revokeLink", "/drawings/:id/link", { params: id, success: NoContent, error: Failures }),
  HttpApiEndpoint.get("openLink", "/links/:token", {
    params: { token: Schema.String },
    success: Schema.Struct({ drawingId: Schema.NullOr(Schema.String), locked: Schema.Boolean, access: D.LinkAccess, guestComments: Schema.Boolean }),
    error: Failures
  })
).middleware(Identify)

const people = HttpApiGroup.make("people").add(
  HttpApiEndpoint.get("list", "/people", { success: Schema.Array(D.Person), error: Failures }),
  HttpApiEndpoint.get("presence", "/presence", { success: Schema.Array(D.Presence), error: Failures }),
  HttpApiEndpoint.get("users", "/users", {
    success: Schema.Array(Schema.Struct({ ...D.User.fields, drawings: Schema.Finite })),
    error: Failures
  }),
  HttpApiEndpoint.patch("updateUser", "/users/:id", {
    params: id,
    payload: Schema.Struct({ role: Schema.optional(D.Role), disabled: Schema.optional(Schema.Boolean) }),
    success: NoContent,
    error: Failures
  }),
  HttpApiEndpoint.post("resetPassword", "/users/:id/password", {
    params: id,
    success: Schema.Struct({ url: Schema.String, expiresAt: Schema.DateFromString }),
    error: Failures
  }),
  HttpApiEndpoint.get("invites", "/invites", { success: Schema.Array(D.Invite), error: Failures }),
  HttpApiEndpoint.post("createInvite", "/invites", {
    payload: Schema.Struct({ email: Schema.String, role: D.Role }),
    success: D.Invite,
    error: Failures
  }),
  HttpApiEndpoint.post("renewInvite", "/invites/:id/renew", { params: id, success: D.Invite, error: Failures }),
  HttpApiEndpoint.delete("cancelInvite", "/invites/:id", { params: id, success: NoContent, error: Failures }),
  HttpApiEndpoint.get("showInvite", "/invitation/:token", {
    params: { token: Schema.String },
    success: Schema.Struct({
      from: Schema.String,
      email: Schema.String,
      /** What it opens, besides an account. */
      kind: Schema.Literals(["account", "workspace", "drawing"]),
      /** Title of the drawing, or name of the workspace. Null for the workspace of a person. */
      target: Schema.NullOr(Schema.String),
      access: D.LinkAccess,
      expiresAt: Schema.DateFromString
    }),
    error: Failures
  })
).middleware(Identify)

const guest = { guestName: Schema.optional(Schema.String.check(Schema.isMaxLength(60))) }
const Body = Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(5000))

const comments = HttpApiGroup.make("comments").add(
  HttpApiEndpoint.get("list", "/drawings/:id/threads", { params: id, success: Schema.Array(D.Thread), error: Failures }),
  HttpApiEndpoint.post("open", "/drawings/:id/threads", {
    params: id,
    // With an element, x and y count from its top left corner, so that the thread follows it.
    payload: Schema.Struct({ x: Schema.Finite, y: Schema.Finite, elementId: Schema.NullOr(Schema.String), body: Body, mentions: Schema.Array(D.Id), ...guest }),
    success: D.Thread,
    error: Failures
  }),
  HttpApiEndpoint.post("reply", "/drawings/:id/threads/:thread/comments", {
    params: { ...id, thread: D.Id },
    payload: Schema.Struct({ body: Body, mentions: Schema.Array(D.Id), ...guest }),
    success: NoContent,
    error: Failures
  }),
  HttpApiEndpoint.patch("resolve", "/drawings/:id/threads/:thread", {
    params: { ...id, thread: D.Id },
    payload: Schema.Struct({ resolved: Schema.Boolean }),
    success: NoContent,
    error: Failures
  }),
  HttpApiEndpoint.delete("remove", "/drawings/:id/threads/:thread", {
    params: { ...id, thread: D.Id },
    success: NoContent,
    error: Failures
  })
).middleware(Identify)

const NewItem = Schema.Struct({ name: Schema.String, elements: D.LibraryItem.fields.elements })
const libraries = HttpApiGroup.make("libraries").add(
  HttpApiEndpoint.get("list", "/libraries", { success: Schema.Array(D.Library), error: Failures }),
  HttpApiEndpoint.post("create", "/libraries", {
    payload: Schema.Struct({ name: D.Name, items: Schema.Array(NewItem) }),
    success: D.Library,
    error: Failures
  }),
  HttpApiEndpoint.patch("update", "/libraries/:id", {
    params: id,
    payload: Schema.Struct({ name: Schema.optional(D.Name), /** The workspace whose people see it. Null: only its owner does. */ workspaceId: Schema.optional(Schema.NullOr(D.Id)) }),
    success: NoContent,
    error: Failures
  }),
  HttpApiEndpoint.delete("remove", "/libraries/:id", { params: id, success: NoContent, error: Failures }),
  HttpApiEndpoint.post("addItem", "/libraries/:id/items", { params: id, payload: NewItem, success: D.LibraryItem, error: Failures }),
  HttpApiEndpoint.patch("renameItem", "/libraries/:id/items/:item", {
    params: { ...id, item: D.Id },
    payload: Schema.Struct({ name: D.Name }),
    success: NoContent,
    error: Failures
  }),
  HttpApiEndpoint.delete("removeItem", "/libraries/:id/items/:item", {
    params: { ...id, item: D.Id },
    success: NoContent,
    error: Failures
  })
).middleware(Identify)

const keys = HttpApiGroup.make("keys").add(
  HttpApiEndpoint.get("list", "/keys", { success: Schema.Array(D.ApiKey), error: Failures }),
  HttpApiEndpoint.post("create", "/keys", {
    payload: Schema.Struct({ name: D.Name, write: Schema.Boolean, collectionId: Schema.NullOr(D.Id) }),
    success: Schema.Struct({ key: D.ApiKey, secret: Schema.String }),
    error: Failures
  }),
  HttpApiEndpoint.delete("revoke", "/keys/:id", { params: id, success: NoContent, error: Failures })
).middleware(Identify)

const AiInput = Schema.Struct({
  provider: D.AiProvider,
  model: Schema.String,
  baseUrl: Schema.String,
  /** Absent: unchanged. null: removed. */
  key: Schema.optional(Schema.NullOr(Schema.String))
})
const ai = HttpApiGroup.make("ai").add(
  HttpApiEndpoint.post("diagram", "/ai/diagram", {
    payload: Schema.Struct({
      prompt: Schema.String.check(Schema.isMinLength(3), Schema.isMaxLength(8000)),
      kind: Schema.Literals(["flowchart", "sequence", "er", "state"])
    }),
    success: Schema.Struct({ mermaid: Schema.String }),
    error: [...Failures, Upstream]
  }),
  HttpApiEndpoint.post("code", "/ai/code", {
    payload: Schema.Struct({ image: Schema.String, texts: Schema.String }),
    success: Schema.Struct({ html: Schema.String }),
    error: [...Failures, Upstream]
  }),
  HttpApiEndpoint.get("settings", "/ai/settings/:scope", {
    params: { scope: Schema.Literals(["instance", "mine"]) },
    success: Schema.NullOr(D.AiSettings),
    error: Failures
  }),
  HttpApiEndpoint.put("setSettings", "/ai/settings/:scope", {
    params: { scope: Schema.Literals(["instance", "mine"]) },
    payload: AiInput,
    success: NoContent,
    error: Failures
  })
).middleware(Identify)

const instance = HttpApiGroup.make("instance").add(
  HttpApiEndpoint.get("status", "/instance", {
    success: Schema.Struct({
      backups: Schema.Array(D.Backup),
      every: D.BackupEvery,
      keep: Schema.Finite,
      storage: Schema.String,
      issuer: Schema.NullOr(Schema.String),
      lastError: Schema.NullOr(Schema.String)
    }),
    error: Failures
  }),
  HttpApiEndpoint.put("schedule", "/instance/backups", { payload: Schema.Struct({ every: D.BackupEvery }), success: NoContent, error: Failures }),
  HttpApiEndpoint.post("backup", "/instance/backups", { success: D.Backup, error: [...Failures, Upstream] }),
  HttpApiEndpoint.post("restore", "/instance/restore", { payload: Schema.Struct({ key: Schema.String }), success: NoContent, error: [...Failures, Upstream] }),
  HttpApiEndpoint.post("testStorage", "/instance/storage", { success: NoContent, error: [...Failures, Upstream] })
).middleware(Identify)

export class Api extends HttpApi.make("obstilidraw")
  .add(system, drawings, collections, workspaces, sharing, people, comments, libraries, keys, ai, instance)
  .prefix("/api/v1")
  .annotateMerge(OpenApi.annotations({
    title: "Obstilidraw",
    version: "1",
    description: "Every call accepts an API key as a bearer token: `Authorization: Bearer obd_...`."
  }))
{}
