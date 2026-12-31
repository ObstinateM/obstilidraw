import { Schema } from "effect"

export const Role = Schema.Literals(["admin", "edit", "read"])
export type Role = typeof Role.Type

/** What somebody may do on one drawing or one collection, weakest first. */
export const Access = Schema.Literals(["read", "comment", "edit", "manage"])
export type Access = typeof Access.Type

const RANK: Record<Access, number> = { read: 1, comment: 2, edit: 3, manage: 4 }
export const allows = (have: Access | null, need: Access): boolean => have !== null && RANK[have] >= RANK[need]
export const strongest = (...all: ReadonlyArray<Access | null>): Access | null =>
  all.reduce<Access | null>((best, a) => (a !== null && (best === null || RANK[a] > RANK[best]) ? a : best), null)

export const Id = Schema.String.check(Schema.isUUID())
export const Name = Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(200))

const Count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }))

/**
 * A drawing element as Excalidraw writes it. Only the fields the server reads
 * are declared; everything else travels untouched.
 */
export const Element = Schema.StructWithRest(
  Schema.Struct({
    id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    type: Schema.String,
    x: Schema.Finite,
    y: Schema.Finite,
    width: Schema.Finite,
    height: Schema.Finite,
    version: Count,
    versionNonce: Count,
    isDeleted: Schema.Boolean
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
)
export type Element = typeof Element.Type
export const Elements = Schema.Array(Element)

export const AppState = Schema.Record(Schema.String, Schema.Unknown)

export const User = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  email: Schema.String,
  role: Role,
  color: Schema.String,
  disabled: Schema.Boolean,
  lastSeenAt: Schema.NullOr(Schema.DateFromString)
})
export type User = typeof User.Type

export const Person = Schema.Struct({ id: Schema.String, name: Schema.String, color: Schema.String })
export type Person = typeof Person.Type

/** Somebody who has the application open right now. */
export const Presence = Schema.Struct({
  ...Person.fields,
  /** What they have open, among the drawings that the caller may open too. */
  drawings: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String }))
})
export type Presence = typeof Presence.Type

export const Collection = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** Everybody on the instance gets this access; null means members only. */
  teamAccess: Schema.NullOr(Schema.Literals(["read", "edit"])),
  personal: Schema.Boolean,
  access: Access,
  drawings: Schema.Finite,
  members: Schema.Finite
})
export type Collection = typeof Collection.Type

export const Member = Schema.Struct({
  user: Person,
  email: Schema.String,
  access: Access,
  /** True when the access comes from the collection and cannot be changed here. */
  inherited: Schema.Boolean
})
export type Member = typeof Member.Type

export const DrawingSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  collectionId: Schema.String,
  collectionName: Schema.String,
  access: Access,
  rev: Schema.Finite,
  createdAt: Schema.DateFromString,
  updatedAt: Schema.DateFromString,
  updatedBy: Schema.NullOr(Person),
  people: Schema.Array(Person),
  /** Who has it open right now, each person once. */
  live: Schema.Array(Person),
  /** Open threads that mention the caller. */
  mentions: Schema.Finite,
  deletedAt: Schema.NullOr(Schema.DateFromString),
  deletedBy: Schema.NullOr(Person)
})
export type DrawingSummary = typeof DrawingSummary.Type

export const Slide = Schema.Struct({ frameId: Schema.String, notes: Schema.String })
export type Slide = typeof Slide.Type
export const Deck = Schema.Struct({
  slides: Schema.Array(Slide),
  followView: Schema.Boolean,
  animate: Schema.Boolean
})
export type Deck = typeof Deck.Type
export const emptyDeck: Deck = { slides: [], followView: true, animate: true }

export const Drawing = Schema.Struct({
  ...DrawingSummary.fields,
  elements: Elements,
  appState: AppState,
  deck: Deck
})
export type Drawing = typeof Drawing.Type

export const VersionSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
  summary: Schema.String,
  authors: Schema.Array(Schema.String),
  createdAt: Schema.DateFromString
})
export type VersionSummary = typeof VersionSummary.Type

export const Version = Schema.Struct({
  ...VersionSummary.fields,
  elements: Elements,
  appState: AppState,
  added: Schema.Array(Schema.String),
  changed: Schema.Array(Schema.String),
  removed: Schema.Finite
})
export type Version = typeof Version.Type

export const LinkAccess = Schema.Literals(["read", "comment", "edit"])
export const ShareLink = Schema.Struct({
  id: Schema.String,
  token: Schema.String,
  access: LinkAccess,
  guestComments: Schema.Boolean,
  hasPassword: Schema.Boolean,
  expiresAt: Schema.NullOr(Schema.DateFromString)
})
export type ShareLink = typeof ShareLink.Type

export const Invite = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  role: Role,
  target: Schema.NullOr(Schema.String),
  expiresAt: Schema.DateFromString,
  /** Only present when the invite was just created or renewed. */
  url: Schema.NullOr(Schema.String)
})
export type Invite = typeof Invite.Type

export const Comment = Schema.Struct({
  id: Schema.String,
  author: Person,
  guest: Schema.Boolean,
  body: Schema.String,
  createdAt: Schema.DateFromString
})
export type Comment = typeof Comment.Type

export const Thread = Schema.Struct({
  id: Schema.String,
  x: Schema.Finite,
  y: Schema.Finite,
  elementId: Schema.NullOr(Schema.String),
  resolvedAt: Schema.NullOr(Schema.DateFromString),
  mentionsMe: Schema.Boolean,
  comments: Schema.Array(Comment)
})
export type Thread = typeof Thread.Type

export const LibraryItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  elements: Schema.Array(Schema.Record(Schema.String, Schema.Unknown))
})
export type LibraryItem = typeof LibraryItem.Type
export const Library = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  shared: Schema.Boolean,
  mine: Schema.Boolean,
  owner: Schema.String,
  items: Schema.Array(LibraryItem)
})
export type Library = typeof Library.Type

export const ApiKey = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  prefix: Schema.String,
  write: Schema.Boolean,
  collectionId: Schema.NullOr(Schema.String),
  collectionName: Schema.NullOr(Schema.String),
  owner: Schema.String,
  lastUsedAt: Schema.NullOr(Schema.DateFromString),
  createdAt: Schema.DateFromString
})
export type ApiKey = typeof ApiKey.Type

export const SearchHit = Schema.Struct({
  drawingId: Schema.String,
  title: Schema.String,
  collectionName: Schema.String,
  kind: Schema.Literals(["title", "text", "comment"]),
  elementId: Schema.NullOr(Schema.String),
  text: Schema.String,
  author: Schema.NullOr(Person),
  rev: Schema.Finite
})
export type SearchHit = typeof SearchHit.Type

export const Backup = Schema.Struct({
  key: Schema.String,
  size: Schema.Finite,
  createdAt: Schema.DateFromString
})
export type Backup = typeof Backup.Type

export const AiProvider = Schema.Literals(["anthropic", "openai"])
export const AiSettings = Schema.Struct({
  provider: AiProvider,
  model: Schema.String,
  baseUrl: Schema.String,
  hasKey: Schema.Boolean
})
export type AiSettings = typeof AiSettings.Type

export const BackupEvery = Schema.Literals(["6h", "daily", "weekly", "never"])

export const Me = Schema.Struct({
  user: Schema.NullOr(User),
  instance: Schema.Struct({
    name: Schema.String,
    version: Schema.String,
    url: Schema.String,
    /** Text of the button of the identity provider. null: there is none. */
    loginLabel: Schema.NullOr(Schema.String),
    /** People sign in with an address and a password. */
    passwords: Schema.Boolean,
    /** Nobody has an account yet: the first person creates theirs. */
    setup: Schema.Boolean,
    ai: Schema.Boolean
  }),
  personalCollectionId: Schema.NullOr(Schema.String),
  hasPassword: Schema.Boolean
})
export type Me = typeof Me.Type
