<div align="center">

# Obstilidraw

**A self-hosted alternative to Excalidraw Plus.**

The open source [Excalidraw](https://github.com/excalidraw/excalidraw) editor, with what drawing with other people needs around it:
accounts, folders, live collaboration, sharing, comments, version history, presentations and an AI assistant. On your own server, with your own data.

[Install](#install) · [Features](#features) · [Settings](#settings) · [API and MCP](#api-and-mcp)

![Two people on the same drawing, with a comment](docs/editor.png)

</div>

## Install

You need Docker. Everything else is in the box: no account elsewhere, no identity provider, no storage service.

```bash
mkdir obstilidraw && cd obstilidraw
curl -O https://raw.githubusercontent.com/ObstinateM/obstilidraw/main/docker-compose.yml
docker compose up -d
```

Open <http://localhost:3000> and create your account. **The first account is the admin**, so do it right away if other people can reach the server.

Everybody has their own workspace. Invite people to all of yours with the button next to My workspace, or to one drawing with its Share button: you get a link to send them, and they choose their own password. For work, a client or a club, New workspace makes a separate one, with its own name and its own people.

**Opening it from another device?** Tell it the address people type, in a `.env` file next to `docker-compose.yml`, then run `docker compose up -d` again:

```bash
PUBLIC_URL=http://192.168.1.10:3000
```

On the internet, put a reverse proxy with HTTPS in front (Caddy, Traefik, nginx...), let WebSockets through, and use the `https://` address. HTTPS is also what makes offline mode and installing it as an app possible: browsers keep both for secure pages.

**Updating** is `docker compose pull && docker compose up -d`. The database is updated at startup.

**Lost password?** An admin makes a new link in Accounts. If you are the only admin:

```bash
docker compose exec obstilidraw node src/server/reset-password.ts you@example.com
```

## Features

The interface is in English and in French. It follows the browser, and the menu of your account changes it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/home-dark.png">
  <img alt="The drawings of a collection" src="docs/home.png">
</picture>

### Organize

- A workspace for each person, with collections, drafts and thumbnails. Nobody else sees it until they are invited, admins included.
- Shared workspaces for a company, a client or a club, as many as you like. Several people can manage one, so it outlives whoever made it.
- Shape libraries, private or shared with one workspace, with `.excalidrawlib` import.
- Search in titles, in the text inside drawings and in comments.
- Trash kept for 30 days.
- Import `.excalidraw` files or a whole `.zip`, export everything the same way. Nothing locks you in.

### Draw together

- Live cursors and edits, automatic saving.
- See who is online and on which drawing, from any page. Click a face to follow their pointer.
- Draw a rough shape by hand and it becomes a clean rectangle, ellipse, diamond, line or arrow. Sticky notes and a paint bucket are there too.
- Works offline: open recent drawings, make new ones, and everything is sent when the network is back.
- Works on phones and tablets, in light and dark.

### Share

- Invite somebody to a whole workspace or to a single drawing, to view, comment or edit.
- Admins manage accounts, backups and settings, not the drawings of others.
- Public links to read, comment or edit without an account, with an optional password and expiry date, and an embed for your own pages.

![The sharing dialog](docs/share.png)

### Discuss and go back

- Comments pinned on the drawing, with mentions and resolution. Guests can take part.
- Automatic and named versions. See what changed in each one, restore it, or open it as a copy.

![The history, with what was added](docs/history.png)

### Present

- Frames become slides, with private notes, a timer and a laser pointer.
- For a call in Meet, Teams or Zoom, a separate window holds the slide alone. Share that window: your notes stay on your side.
- The audience follows live from their own phone, raises a hand or leaves a comment.
- Export to PDF and PowerPoint.

| Speaker | Audience |
|---|---|
| <img alt="Speaker view with notes and next slide" src="docs/speaker.png"> | <img alt="The same slide on a phone" src="docs/phone.png" width="240"> |

### Let an assistant help

- Turn a description into an editable diagram, or a wireframe into HTML.
- Bring your own key: Anthropic, OpenAI, or any compatible API, including a model that runs at home. Without a key, nothing is sent anywhere.
- An MCP server and a REST API, so that your own tools can search, read, create and change drawings.

![A diagram proposed from a sentence](docs/assistant.png)

### Run it

- One container and Postgres. Images go in a plain folder, or in S3-compatible storage if you prefer.
- Scheduled backups of everything, and restore from the interface.
- Accounts with a password out of the box, or single sign-on with any OpenID Connect provider, with roles from groups.

## Settings

Everything is optional with the compose file. Write what you need in `.env`.

| Variable | Default | |
|---|---|---|
| `PUBLIC_URL` | `http://localhost:3000` | Address people type, without a path |
| `INSTANCE_NAME` | host of `PUBLIC_URL` | Shown on the sign-in page |
| `BACKUPS_KEPT` | `30` | |
| `DATABASE_URL` | set by the compose file | `postgres://user:password@host:5432/name`, Postgres 15 or later |

**Storage.** By default, images and backups are files in the `obstilidraw` volume. To use S3-compatible storage:

| Variable | Default | |
|---|---|---|
| `S3_BUCKET`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | none | |
| `S3_REGION` | `us-east-1` | |
| `DATA_DIR` | `/data` in the image | The folder used without S3 |

Choose before you start: files are not moved from one to the other.

**Single sign-on.** For authentik, Keycloak, Authelia, Google and other OpenID Connect providers. The redirect address is `<PUBLIC_URL>/auth/callback`. Once it is set, it replaces accounts with a password.

| Variable | Default | |
|---|---|---|
| `OIDC_ISSUER` | none | Exactly as the provider writes it, final slash included |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | none | |
| `PASSWORD_LOGIN` | `false` with single sign-on | `true` keeps accounts with a password next to it |
| `OIDC_LABEL` | `Continue with SSO` | Text of the button. `Continue with <name>` is translated |
| `OIDC_OPEN` | `false` | Let in anybody the provider accepts, without an invitation |
| `OIDC_ADMIN_GROUP`, `OIDC_MEMBER_GROUP` | none | People of these groups get in without an invitation, as admins or members |
| `OIDC_GROUPS_CLAIM` | `groups` | Claim that lists the groups of a person |
| `OIDC_SCOPES` | `openid email profile` | |
| `OIDC_TRUST_EMAIL` | `false` | Accept addresses the provider does not mark as verified (`email_verified`). Needed with authentik 2025.10 and later. Set it only when people cannot choose their address by themselves |

**Assistant.** It can also be set in the settings of the interface, for everybody or for yourself.

| Variable | Default | |
|---|---|---|
| `AI_API_KEY` | none | Turns the assistant on for everybody |
| `AI_PROVIDER` | `anthropic` | Or `openai`, for any compatible API |
| `AI_MODEL`, `AI_BASE_URL` | per provider | |

**Without compose**, the image is `ghcr.io/obstinatem/obstilidraw/app`, for amd64 and arm64. It listens on port 3000 and writes in `/data` as user 1000. `GET /api/v1/health` answers 200 when it is up.

## API and MCP

Create a key in Settings, API and MCP. It is read-only or read-write, for every collection you see or only one. Send it as `Authorization: Bearer <key>`. The reference is at `/api/v1/docs` on your instance, and its OpenAPI description at `/api/v1/openapi.json`.

The MCP server is at `/mcp` (Streamable HTTP), with the same keys.

## Good to know

- **Run one replica.** Live rooms are in the memory of the server.
- **Not end-to-end encrypted.** The server reads the drawings, to search, render and present them. Whoever runs it can read them too.
- **Everybody signed in sees who is online.** The names of drawings are only shown to people who may open them.
- **The editor is a preview of the next Excalidraw**, pinned to one version. Drawings that use its new shapes do not open well in the current stable one.
- **Backups contain everything**, including AI keys saved in the settings, in clear. By default they sit next to the data: copy them to another machine. They are made in memory, so past a few gigabytes of images, back up Postgres and the storage with your own tools.
- **It sends no e-mail.** Invitations and new passwords are links to copy, and mentions show on the home page.
- The PNG made by the server (thumbnails, API) can differ slightly from the editor: emoji are left out, and WebP, AVIF and BMP images are replaced by a placeholder.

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

The server is in `src/server` ([Effect](https://effect.website), Postgres), the web application in `src/web` (React), and what they share, API contract included, in `src/shared`. `CLAUDE.md` holds the rules of the code, and [docs/design.md](docs/design.md) those of the interface.

## License

MIT. Excalidraw and its fonts have their own licenses: the editor is MIT, and its fonts are mostly under the SIL Open Font License.

Obstilidraw is an independent project. It is not made by, affiliated with or endorsed by Excalidraw.
