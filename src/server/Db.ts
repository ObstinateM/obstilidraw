import { PgClient, PgMigrator } from "@effect/sql-pg"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { AppConfig } from "./Config.ts"

const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase())
const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)

/** The words the server stored in French until version 0.3. Backups made then still hold them. */
export const oldWords = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql`UPDATE collections SET name = 'Drafts' WHERE personal_of IS NOT NULL AND name = 'Brouillons'`
  yield* sql`UPDATE versions SET summary = regexp_replace(regexp_replace(regexp_replace(
      replace(replace(summary, 'création', 'created'), 'aucun changement visible', 'no visible change'),
      ' ajoutés?', ' added'), ' modifiés?', ' changed'), ' supprimés?', ' deleted')
    WHERE summary ~ '^(création|aucun changement visible|[0-9]+ (ajouté|modifié|supprimé)s?(, |$))'`
})

const migrations = PgMigrator.fromRecord({
  "0001_initial": Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`
    yield* sql`CREATE TABLE settings (key text PRIMARY KEY, value json NOT NULL)`
    yield* sql`CREATE TABLE users (
      id uuid PRIMARY KEY,
      subject text UNIQUE,
      email text NOT NULL,
      name text NOT NULL,
      color text NOT NULL,
      role text NOT NULL CHECK (role IN ('admin', 'edit', 'read')),
      role_from_group boolean NOT NULL DEFAULT false,
      disabled boolean NOT NULL DEFAULT false,
      ai json,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_seen_at timestamptz
    )`
    yield* sql`CREATE UNIQUE INDEX users_email ON users (lower(email))`
    yield* sql`CREATE TABLE sessions (
      token_hash text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
      expires_at timestamptz NOT NULL
    )`
    yield* sql`CREATE TABLE collections (
      id uuid PRIMARY KEY,
      name text NOT NULL,
      personal_of uuid UNIQUE REFERENCES users ON DELETE CASCADE,
      team_access text CHECK (team_access IN ('read', 'edit')),
      created_by uuid REFERENCES users ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`
    yield* sql`CREATE TABLE collection_members (
      collection_id uuid NOT NULL REFERENCES collections ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
      access text NOT NULL CHECK (access IN ('read', 'edit', 'manage')),
      PRIMARY KEY (collection_id, user_id)
    )`
    yield* sql`CREATE TABLE drawings (
      id uuid PRIMARY KEY,
      collection_id uuid NOT NULL REFERENCES collections ON DELETE CASCADE,
      title text NOT NULL,
      search_title text NOT NULL,
      search_body text NOT NULL DEFAULT '',
      elements json NOT NULL DEFAULT '[]',
      app_state json NOT NULL DEFAULT '{}',
      deck json,
      rev integer NOT NULL DEFAULT 0,
      created_by uuid REFERENCES users ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_by uuid REFERENCES users ON DELETE SET NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_by uuid REFERENCES users ON DELETE SET NULL,
      deleted_at timestamptz
    )`
    yield* sql`CREATE INDEX drawings_collection ON drawings (collection_id, updated_at DESC)`
    yield* sql`CREATE INDEX drawings_title ON drawings USING gin (search_title gin_trgm_ops)`
    yield* sql`CREATE INDEX drawings_body ON drawings USING gin (search_body gin_trgm_ops)`
    yield* sql`CREATE TABLE drawing_members (
      drawing_id uuid NOT NULL REFERENCES drawings ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
      access text NOT NULL CHECK (access IN ('read', 'comment', 'edit', 'manage')),
      PRIMARY KEY (drawing_id, user_id)
    )`
    yield* sql`CREATE TABLE editors (
      drawing_id uuid NOT NULL REFERENCES drawings ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
      at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (drawing_id, user_id)
    )`
    yield* sql`CREATE TABLE visits (
      drawing_id uuid NOT NULL REFERENCES drawings ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
      at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (drawing_id, user_id)
    )`
    yield* sql`CREATE TABLE files (
      drawing_id uuid NOT NULL REFERENCES drawings ON DELETE CASCADE,
      id text NOT NULL,
      mime text NOT NULL,
      size integer NOT NULL,
      storage_key text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (drawing_id, id)
    )`
    yield* sql`CREATE TABLE versions (
      id uuid PRIMARY KEY,
      drawing_id uuid NOT NULL REFERENCES drawings ON DELETE CASCADE,
      name text,
      summary text NOT NULL,
      authors json NOT NULL,
      elements json NOT NULL,
      app_state json NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`
    yield* sql`CREATE INDEX versions_drawing ON versions (drawing_id, created_at DESC)`
    yield* sql`CREATE TABLE share_links (
      id uuid PRIMARY KEY,
      drawing_id uuid NOT NULL UNIQUE REFERENCES drawings ON DELETE CASCADE,
      token text NOT NULL UNIQUE,
      access text NOT NULL CHECK (access IN ('read', 'comment', 'edit')),
      guest_comments boolean NOT NULL,
      password_hash text,
      expires_at timestamptz,
      created_by uuid REFERENCES users ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`
    yield* sql`CREATE TABLE invites (
      id uuid PRIMARY KEY,
      token_hash text NOT NULL UNIQUE,
      email text NOT NULL,
      role text NOT NULL,
      collection_id uuid REFERENCES collections ON DELETE CASCADE,
      drawing_id uuid REFERENCES drawings ON DELETE CASCADE,
      access text NOT NULL,
      created_by uuid REFERENCES users ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      accepted_at timestamptz
    )`
    yield* sql`CREATE TABLE threads (
      id uuid PRIMARY KEY,
      drawing_id uuid NOT NULL REFERENCES drawings ON DELETE CASCADE,
      element_id text,
      x double precision NOT NULL,
      y double precision NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      resolved_at timestamptz,
      resolved_by uuid REFERENCES users ON DELETE SET NULL
    )`
    yield* sql`CREATE INDEX threads_drawing ON threads (drawing_id)`
    yield* sql`CREATE TABLE comments (
      id uuid PRIMARY KEY,
      thread_id uuid NOT NULL REFERENCES threads ON DELETE CASCADE,
      user_id uuid REFERENCES users ON DELETE SET NULL,
      guest_name text,
      body text NOT NULL,
      search_body text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`
    yield* sql`CREATE INDEX comments_thread ON comments (thread_id, created_at)`
    yield* sql`CREATE INDEX comments_search ON comments USING gin (search_body gin_trgm_ops)`
    yield* sql`CREATE TABLE mentions (
      comment_id uuid NOT NULL REFERENCES comments ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
      PRIMARY KEY (comment_id, user_id)
    )`
    yield* sql`CREATE INDEX mentions_user ON mentions (user_id)`
    yield* sql`CREATE TABLE libraries (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
      name text NOT NULL,
      shared boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now()
    )`
    yield* sql`CREATE TABLE library_items (
      id uuid PRIMARY KEY,
      library_id uuid NOT NULL REFERENCES libraries ON DELETE CASCADE,
      name text NOT NULL,
      elements json NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`
    yield* sql`CREATE INDEX library_items_library ON library_items (library_id, created_at)`
    yield* sql`CREATE TABLE api_keys (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
      name text NOT NULL,
      prefix text NOT NULL,
      key_hash text NOT NULL UNIQUE,
      write boolean NOT NULL,
      collection_id uuid REFERENCES collections ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz
    )`
  }),
  "0002_passwords": Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql`ALTER TABLE users ADD COLUMN password_hash text, ADD COLUMN reset_hash text UNIQUE, ADD COLUMN reset_expires_at timestamptz`
  }),
  "0003_english": oldWords
})

const Client = Layer.unwrap(Effect.gen(function*() {
  const config = yield* AppConfig
  return PgClient.layer({
    url: config.databaseUrl,
    maxConnections: 10,
    maxMessageSize: 256 * 1024 * 1024,
    transformResultNames: camel,
    transformQueryNames: snake,
    transformJson: false
  })
}))

/** A connected, fully migrated database. */
export const DbLayer = PgMigrator.layer({ loader: migrations }).pipe(Layer.provideMerge(Client))
