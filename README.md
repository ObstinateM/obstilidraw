# Obstilidraw

A workspace for [Excalidraw](https://github.com/excalidraw/excalidraw) drawings that you host yourself: accounts, folders, live collaboration, sharing, comments, history and presentations, around the open source Excalidraw editor.

![The editor with two people on the same drawing](docs/editor.png)

Obstilidraw is an independent project. It is not made by, affiliated with or endorsed by Excalidraw. The interface is in French only.

## What it does

- **Drawings**: collections, private drafts, thumbnails, trash (30 days), search in titles, in the text of drawings and in comments.
- **Together**: live cursors and edits, automatic saving, edits made offline sent when the network is back.
- **Sharing**: rights per person and per collection, public links to read, comment or edit, with a password, an expiry date and an embed page.
- **History**: automatic and named versions, what changed in each, restore or open as a copy.
- **Comments**: threads pinned to the drawing, mentions, resolution, guests without an account.
- **Presentations**: frames become slides, with notes, a live mode people follow from their phone, raised hands, PDF and PowerPoint export.
- **Shapes**: personal and team libraries, `.excalidrawlib` import.
- **Assistants**: a REST API with scoped keys and an OpenAPI description, an MCP server, text to diagram and wireframe to HTML with your own AI key.
- **Operations**: one container and Postgres, images on disk or S3, scheduled backups with restore, import and export of everything as `.excalidraw` files.

## Try it

```bash
git clone https://github.com/ObstinateM/obstilidraw.git && cd obstilidraw
docker compose up
```

Open <http://localhost:3000> and sign in with `admin@example.com` and `password`. This demo uses [Dex](https://dexidp.io) as identity provider and well-known passwords: it is for your own machine only.

## Install it

The image is `ghcr.io/obstinatem/obstilidraw/app`, for amd64 and arm64. It listens on port 3000, needs a Postgres database (15 or later) and an OpenID Connect provider (authentik, Keycloak, Authelia, Dex, Google...), and writes in `/data` unless S3 is configured. Tables are created and updated at startup.

In your provider, the redirect address is `<PUBLIC_URL>/auth/callback`. Put a reverse proxy with TLS in front, and let WebSockets through.

The first person who signs in becomes admin. After that, people get in when an admin invited their address, when they belong to a mapped group, or freely with `OIDC_OPEN=true`.

| Variable | Default | |
|---|---|---|
| `PUBLIC_URL` | `http://localhost:3000` | Address people type, without a path |
| `DATABASE_URL` | required | `postgres://user:password@host:5432/name` |
| `OIDC_ISSUER` | required | Exactly as the provider writes it, final slash included |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | required | |
| `OIDC_LABEL` | `Continuer avec le SSO` | Text of the sign-in button |
| `OIDC_SCOPES` | `openid email profile` | |
| `OIDC_GROUPS_CLAIM` | `groups` | Claim that lists the groups of a person |
| `OIDC_ADMIN_GROUP`, `OIDC_EDITOR_GROUP`, `OIDC_READER_GROUP` | none | Members get in with this role, without an invitation |
| `OIDC_TRUST_EMAIL` | `false` | Accept addresses the provider does not mark as verified (`email_verified`). Needed with authentik 2025.10 and later. Set it only when people cannot choose their address by themselves |
| `OIDC_OPEN` | `false` | Let in anybody the provider accepts |
| `OIDC_DEFAULT_ROLE` | `edit` | Their role: `edit` or `read` |
| `INSTANCE_NAME` | host of `PUBLIC_URL` | |
| `DATA_DIR` | `/data` in the image | Images and backups, without S3 |
| `S3_BUCKET`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | none | Images and backups on S3-compatible storage |
| `S3_REGION` | `us-east-1` | |
| `BACKUPS_KEPT` | `30` | |
| `AI_API_KEY` | none | Turns the assistant on for everybody. It can also be set in the settings |
| `AI_PROVIDER` | `anthropic` | Or `openai`, for any compatible API |
| `AI_MODEL`, `AI_BASE_URL` | per provider | |

`GET /api/v1/health` answers 200 when the server is up.

## API and MCP

Create a key in Réglages, API et MCP. It is read-only or read-write, for every collection you see or only one. Send it as `Authorization: Bearer <key>`. The reference is at `/api/v1/docs` on your instance, and its OpenAPI description at `/api/v1/openapi.json`.

The MCP server is at `/mcp` (Streamable HTTP), with the same keys. Assistants can search, read, capture, create and change drawings.

## Good to know

- **Run one replica.** Live rooms are in the memory of the server.
- **Not end-to-end encrypted.** The server reads the drawings, to search, render and present them. Whoever runs it can read them too.
- **Backups contain everything**, including AI keys saved in the settings, in clear. Store them accordingly. They are made in memory: past a few gigabytes of images, back up Postgres and the storage with your own tools.
- **Obstilidraw sends no e-mail.** Invitations are addresses to copy, and mentions show on the home page.
- The PNG made by the server (thumbnails, API) can differ slightly from the editor: emoji are left out, and WebP, AVIF and BMP images are replaced by a placeholder.
- The assistant sends your text, or a picture of your selection, to the AI provider you configured. Nothing is sent without a key.

## Development

You need Node 26, pnpm and Docker.

```bash
pnpm install
pnpm dev
```

Then open <http://localhost:5173>. A test identity provider asks who you want to be; Alice is an admin.

| | |
|---|---|
| `pnpm typecheck` | TypeScript and the checks of Effect |
| `pnpm lint` | Biome |
| `pnpm test` | Unit and server tests. They need Postgres: `docker run -d -p 55433:5432 -e POSTGRES_PASSWORD=test postgres:17-alpine`, or `TEST_DATABASE_URL` |
| `pnpm build && pnpm e2e` | Browser tests on the production build |

The server is in `src/server` ([Effect](https://effect.website), Postgres), the web application in `src/web` (React), and what they share, API contract included, in `src/shared`. `CLAUDE.md` holds the rules of the code.

## License

MIT. Excalidraw and its fonts have their own licenses: the editor is MIT, and its fonts are mostly under the SIL Open Font License.
