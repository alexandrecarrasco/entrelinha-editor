# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

entrelinha is a self-hosted collaborative editor for structured documents (ProseMirror), with
suggestions, comments, history and AI agents that can only suggest. Product text, code and docs
are in English. `README.md` is the user-facing reference (configuration, identity, known limits).

## Commands

Node is not installed on this machine. Run every Node/pnpm command through `scripts/dev`, which
uses a Node 26 + pnpm 12 container (the host needs only Docker).

```sh
scripts/dev pnpm install
scripts/dev pnpm check        # build + typecheck + unit tests, all packages
scripts/dev pnpm test         # unit tests only

# one package, one file, one test
scripts/dev pnpm --filter @entrelinha/schema test
scripts/dev pnpm --filter @entrelinha/schema exec vitest run src/suggestions.test.ts
scripts/dev pnpm --filter @entrelinha/schema exec vitest run src/suggestions.test.ts -t "<test name>"

# editor dev server on :5173, API proxied to :3000
DEV_PORT=5173 scripts/dev pnpm --filter @entrelinha/web dev --host

docker compose up -d          # the whole stack: server, PostgreSQL, Dex (test login)
```

There is no linter or formatter; `pnpm check` is the whole gate (CI runs the same steps, with
PostgreSQL, plus the API and browser tests). `@entrelinha/schema` and `@entrelinha/ext-tables`
are consumed through their `dist/` exports, so after changing either, run `pnpm build` before
the server or web will typecheck or test against the change.

Tests beyond unit level:

| What | Command |
| --- | --- |
| Integration (real PostgreSQL; creates and drops its own databases) | `docker compose up -d db && DEV_NETWORK=entrelinha_default DATABASE_URL=postgres://entrelinha:entrelinha@db:5432/entrelinha scripts/dev pnpm test` |
| Whole stack through the API, real logins | `docker compose up -d && E2E_URL=<address> DEV_NETWORK=host scripts/dev pnpm --filter @entrelinha/server exec vitest run src/e2e.test.ts` |
| Browser (Playwright container; reads the address from `.env`) | `docker compose up -d && scripts/browser-test` (extra arguments go to `playwright test`) |

Without `DATABASE_URL`, the tests that need PostgreSQL are skipped (`describe.skipIf`), so a
green `pnpm test` alone does not cover the authority or the server's storage.

`scripts/record-demo` regenerates `docs/demo/` and `docs/assets/`. Run it only when the user asks.

The stack's address comes from `.env` (`ENTRELINHA_HOST` / `ENTRELINHA_PORT`, default
`localhost:8080`); use it for `E2E_URL`. The API and browser tests log in with the Dex test
accounts, so they need a stack without `ENTRA_*` / `OIDC_*` set. To test beside a stack
that uses another provider, start a second one the way `scripts/record-demo` does
(`docker compose -p <name> -f docker-compose.yml`, its own port, those variables emptied).

## Architecture

pnpm workspace: `packages/schema`, `packages/ext-tables`, `packages/server`, `packages/web`,
plus `e2e` (Playwright) and `examples/agent-review`.

- **Steps are the source of truth.** Every change is a ProseMirror step, stored in order with
  its author in PostgreSQL. Documents, history and version comparisons are rebuilt from steps;
  snapshots only save time. Restoring a version adds steps, it never cuts history.
- **The server is the authority.** `packages/server/src/authority.ts` orders each step, checks
  it against the schema and the sender's role, and stores it before anyone else sees it
  (one writer per version). `hub.ts` is the WebSocket side, `routes.ts` the HTTP API
  (comments, versions, sharing, agent edits); both go through the authority.
- **One kit on both sides.** `@entrelinha/schema` exports `createKit` (core + extensions). The
  server (`packages/server/src/extensions.ts`) and the editor (`packages/web/src/extensions.ts`)
  must build the same kit, so the server accepts exactly what the editor produces. Adding a
  block or mark means an extension registered in both places; `packages/ext-tables` is the
  model to copy, and `docs/extensions.md` describes the API (experimental).
- **Suggestions are marks in the document**, produced by suggestion mode in
  `packages/schema/src/suggestions.ts`. Agents never send steps: they post find/replace pairs,
  and the server turns them into suggestions (`packages/schema/src/edits.ts`), so an agent
  cannot change text directly.
- **MCP.** `POST /api/mcp` (`packages/server/src/mcp.ts`, tools defined in `routes.ts`) lets an
  assistant act as an agent. A *personal agent* (`users.personal_of`) is no document member:
  `accessSubject` / `effectiveRole` in `auth.ts` give it its person's documents, as a
  commenter at most. Any new role lookup must go through those two.
- **Permissions** (owner, editor, commenter, viewer, per document) live in
  `packages/schema/src/permissions.ts` and are enforced on the server for every change.
- **Login** is OpenID Connect (`packages/server/src/auth.ts`): Dex with test accounts by
  default, Entra ID or any other provider through `.env`. Accounts belong to a provider
  address, so changing `ENTRELINHA_HOST` or the provider gives people new accounts.
- **Web** is React + Vite on `@handlewithcare/react-prosemirror`. `prosemirror-view` is pinned
  in `pnpm-workspace.yaml` to the exact version react-prosemirror is built against; upgrade
  both together.

Suggestion mode and the authority have property tests (random edit sequences by several
authors or clients). They check that documents stay valid, that rejecting every suggestion
restores the original, and that all clients converge. A change to either should keep them green.

## Constraints

- Database migrations live in `packages/server/src/migrations.ts`. Never edit one that has
  shipped; add a new one with the next id.
- Pushing, publishing an image or publishing packages needs the user's explicit go-ahead.
