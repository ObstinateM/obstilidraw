# Obstilidraw

Self-hosted workspace for Excalidraw drawings. One package: `src/server` (Effect v4, Postgres), `src/web` (React), `src/shared` (the API contract and the rules both sides follow).

- Code, comments, docs and commits are in English, in plain text: no arrows, emoji or decorative symbols. What people read on screen is in English and in French: write the English in the code with `t()`, and its French in `src/web/french.ts`. The server answers in English with `says()`, translated in `src/shared/messages.ts`.
- Node runs the TypeScript files directly: only erasable syntax, and imports end in `.ts`.
- `src/server/Access.ts` is the only place that decides who may do what. A new route goes through it.
- Every change of a drawing goes through `src/server/Rooms.ts`, never straight to the database.
- The interface is made of the tokens in `src/web/design` and the components of `src/web/ui.tsx`. Read `docs/design.md` before changing it.
- `effect` and every `@effect/*` package stay on the same exact version.
- `pnpm typecheck` runs Effect's own checks. Fix what it reports by reading the source of the package, do not disable it. The unstable API warnings are expected.
- `pnpm dev` needs Docker for Postgres. `pnpm test` runs the unit and server tests, `pnpm e2e` the browser ones.

# Learning more about Effect

This repository uses the Effect Typescript library.

Before writing any Effect code, first read `node_modules/effect/AGENTS.md`
**completely**, and follow the links in the file when required.

If you need to learn more about particular Effect apis and concepts that the
guide doesn't cover, search through the source code in `node_modules/effect/src`.
