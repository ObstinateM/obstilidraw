import { PgClient, PgMigrator } from "@effect/sql-pg"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { AppConfig } from "./Config.ts"

const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase())
const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)

/** The words the server stored in French until version 0.3. */
const oldWords = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql`UPDATE collections SET name = 'Drafts' WHERE personal_of IS NOT NULL AND name = 'Brouillons'`
  yield* sql`UPDATE versions SET summary = regexp_replace(regexp_replace(regexp_replace(
      replace(replace(summary, 'création', 'created'), 'aucun changement visible', 'no visible change'),
      ' ajoutés?', ' added'), ' modifiés?', ' changed'), ' supprimés?', ' deleted')
    WHERE summary ~ '^(création|aucun changement visible|[0-9]+ (ajouté|modifié|supprimé)s?(, |$))'`
})

/**
 * From one team sharing collections to one workspace for each person. A
 * collection goes to whoever created it, if they still managed it. The people it
 * was open to keep each of its drawings, with the rights they had, and never
 * receive the whole workspace: that would show them drawings that were not
 * theirs to see.
 */
const toWorkspaces = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE TABLE workspace_members (
    owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    access text NOT NULL CHECK (access IN ('read', 'comment', 'edit')),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id, user_id),
    CHECK (owner_id <> user_id)
  )`
  yield* sql`CREATE INDEX workspace_members_user ON workspace_members (user_id)`
  yield* sql`CREATE INDEX drawing_members_user ON drawing_members (user_id)`
  yield* sql`ALTER TABLE collections ADD COLUMN owner_id uuid REFERENCES users ON DELETE CASCADE`
  yield* sql`UPDATE collections c SET owner_id = coalesce(
    personal_of,
    (SELECT u.id FROM users u WHERE u.id = c.created_by AND NOT u.disabled AND (u.role = 'admin'
      OR EXISTS (SELECT 1 FROM collection_members m WHERE m.collection_id = c.id AND m.user_id = u.id AND m.access = 'manage'))),
    (SELECT u.id FROM collection_members m JOIN users u ON u.id = m.user_id
      WHERE m.collection_id = c.id AND m.access = 'manage' AND NOT u.disabled ORDER BY u.created_at LIMIT 1),
    (SELECT id FROM users ORDER BY disabled, role <> 'admin', created_at LIMIT 1))`
  yield* sql`CREATE INDEX collections_owner ON collections (owner_id)`

  // Readers of the instance could only comment, whatever else was written.
  yield* sql`UPDATE drawing_members m SET access = 'comment' FROM users u
    WHERE u.id = m.user_id AND u.role = 'read' AND m.access IN ('edit', 'manage')`
  yield* sql`INSERT INTO drawing_members (drawing_id, user_id, access)
    SELECT d.id, u.id, CASE
      WHEN u.role = 'read' THEN 'comment'
      WHEN m.access = 'manage' THEN 'manage'
      WHEN m.access = 'edit' OR c.team_access = 'edit' THEN 'edit'
      ELSE 'comment' END
    FROM drawings d JOIN collections c ON c.id = d.collection_id CROSS JOIN users u
    LEFT JOIN collection_members m ON m.collection_id = c.id AND m.user_id = u.id
    WHERE c.personal_of IS NULL AND u.id <> c.owner_id AND (m.access IS NOT NULL OR c.team_access IS NOT NULL)
    ON CONFLICT (drawing_id, user_id) DO UPDATE SET access = CASE
      WHEN array_position(ARRAY['read', 'comment', 'edit', 'manage'], excluded.access)
        > array_position(ARRAY['read', 'comment', 'edit', 'manage'], drawing_members.access)
      THEN excluded.access ELSE drawing_members.access END`

  yield* sql`ALTER TABLE users DROP CONSTRAINT users_role_check`
  yield* sql`UPDATE users SET role = 'member' WHERE role IN ('edit', 'read')`
  yield* sql`ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'member'))`
  yield* sql`ALTER TABLE invites ADD COLUMN workspace_id uuid REFERENCES users ON DELETE CASCADE, DROP COLUMN collection_id`
  yield* sql`UPDATE invites SET role = 'member' WHERE role IN ('edit', 'read')`
  yield* sql`DROP TABLE collection_members`
  yield* sql`ALTER TABLE collections ALTER COLUMN owner_id SET NOT NULL, DROP COLUMN team_access`
})

/**
 * Workspaces stop being people: some have a name and are shared by those who work
 * there. The personal ones keep the id of their owner, who is now one of their
 * members like the others, with the right to manage.
 */
const sharedWorkspaces = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE TABLE workspaces (
    id uuid PRIMARY KEY,
    name text,
    personal_of uuid UNIQUE REFERENCES users ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (personal_of = id),
    CHECK ((name IS NULL) = (personal_of IS NOT NULL))
  )`
  yield* sql`INSERT INTO workspaces (id, personal_of, created_at) SELECT id, id, created_at FROM users`

  yield* sql`ALTER TABLE workspace_members DROP CONSTRAINT workspace_members_owner_id_fkey,
    DROP CONSTRAINT workspace_members_access_check, DROP CONSTRAINT workspace_members_check`
  yield* sql`ALTER TABLE workspace_members RENAME COLUMN owner_id TO workspace_id`
  yield* sql`ALTER TABLE workspace_members ADD FOREIGN KEY (workspace_id) REFERENCES workspaces ON DELETE CASCADE,
    ADD CHECK (access IN ('read', 'comment', 'edit', 'manage'))`
  yield* sql`INSERT INTO workspace_members (workspace_id, user_id, access, created_at) SELECT id, id, 'manage', created_at FROM users`

  yield* sql`ALTER TABLE collections DROP CONSTRAINT collections_owner_id_fkey`
  yield* sql`ALTER TABLE collections RENAME COLUMN owner_id TO workspace_id`
  yield* sql`ALTER TABLE collections ADD FOREIGN KEY (workspace_id) REFERENCES workspaces ON DELETE CASCADE`
  yield* sql`ALTER INDEX collections_owner RENAME TO collections_workspace`
  yield* sql`ALTER TABLE invites DROP CONSTRAINT invites_workspace_id_fkey`
  yield* sql`ALTER TABLE invites ADD FOREIGN KEY (workspace_id) REFERENCES workspaces ON DELETE CASCADE`

  yield* sql`ALTER TABLE libraries ADD COLUMN workspace_id uuid REFERENCES workspaces ON DELETE SET NULL`
  yield* sql`UPDATE libraries SET workspace_id = owner_id WHERE shared`
  yield* sql`ALTER TABLE libraries DROP COLUMN shared`
})

const steps = {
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
  "0003_english": oldWords,
  "0004_workspaces": toWorkspaces,
  "0005_shared_workspaces": sharedWorkspaces
}

/** Runs the migrations after `from`, up to `to`. A backup made by an earlier version goes through the ones it missed. */
export const migrate = (from: number, to: number) =>
  Effect.forEach(Object.entries(steps), ([name, step]) => {
    const n = Number.parseInt(name, 10)
    return n > from && n <= to ? step : Effect.void
  }, { discard: true })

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
export const DbLayer = PgMigrator.layer({ loader: PgMigrator.fromRecord(steps) }).pipe(Layer.provideMerge(Client))
