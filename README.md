# entrelinha

Collaborative structured documents with review at the centre: real-time editing,
comments, suggestions (including from AI agents) and version history, built on
ProseMirror and hosted by whoever uses it.

> Status: MVP. Phases 1–7 of the plan work end to end; phase 8 (public release) is next.

## See it in a newsroom

![A reporter and an editor working on the same story, with an AI fact-checker](docs/demo/newsroom.gif)

A reporter files a story while the editor suggests changes in real time. An AI
fact-checking agent corrects two figures, but it can only *suggest*, and the copy desk
questions a quote in the margin. The editor accepts what holds up and names the
version for publication, with every change kept and attributed.
([Full-resolution video](docs/demo/newsroom.mp4), 76 s. The newsroom and people are fictional.)

| Suggestions, signed by person or agent | Comments in the margin | History, coloured by author |
| --- | --- | --- |
| ![Suggestions from the editor and the fact-check agent](docs/demo/still-suggestions.png) | ![A comment thread on a quote](docs/demo/still-comments.png) | ![Comparing the first and the final version](docs/demo/still-history.png) |

## Run it

Needs Docker with Compose.

```sh
docker compose up
```

Open <http://localhost:8080> and log in as `alice@example.com`, `bob@example.com` or
`carol@example.com` (password `password`). Each person's first login creates a welcome
document with a suggestion and a comment in it, to show what entrelinha does. These accounts live in [Dex](https://dexidp.io), a local
OpenID Connect provider started by the compose file; see [Identity](#identity) to use
your own.

Data lives in the `pgdata` and `assets` volumes; `docker compose down -v` deletes them.

Set these in a `.env` file next to `docker-compose.yml`:

| Variable | Default | Meaning |
| --- | --- | --- |
| `ENTRELINHA_HOST` | `localhost` | The address people type in their browser; also used for the local login provider |
| `ENTRELINHA_BIND` | `127.0.0.1` | Address to listen on. `127.0.0.1` keeps it to this machine; this machine's network IP opens it to the network |
| `ENTRELINHA_PORT` | `8080` | Port for entrelinha (the local login provider uses 5556) |
| `WELCOME_DOCUMENT` | `true` | Give each person a welcome document on first login |
| `POSTGRES_PASSWORD` | `entrelinha` | Database password; set your own outside local testing |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | local Dex | Identity provider |
| `OIDC_INTERNAL_URL` | `http://dex:5556/dex` | Where the server reaches the provider, if not at the issuer URL |

### Opening it to your local network

For example, for a machine at `192.168.1.20`, put this in `.env`:

```sh
ENTRELINHA_HOST=192.168.1.20
ENTRELINHA_BIND=192.168.1.20
ENTRELINHA_PORT=8080
```

Then `docker compose up -d`, and others on the network open `http://192.168.1.20:8080`.
The test accounts have the password `password`, so only do this on a network you trust.
If the machine's address changes, update `.env` and run `docker compose up -d` again.

After changing the test accounts in `docker-compose.yml`, run
`docker compose up -d --force-recreate dex`: Compose does not notice that change by itself.

Accounts belong to a login provider *address*: after changing `ENTRELINHA_HOST`, logging in
creates new accounts, and documents made under the old address are not visible to them.

## What it does

- **Structured documents.** One title, then paragraphs, headings, lists, quotes, code
  blocks, callouts, images, rules and tables. The schema decides what can go where, and the
  server checks every change against the same schema the editor uses.
- **Real-time editing.** Changes travel as ProseMirror steps over a WebSocket. The
  server orders them, checks them and stores them before anyone else sees them; the
  `steps` table is the source of truth and snapshots can be rebuilt from it.
- **Roles.** Owner, editor, commenter, viewer, per document. Checked on the server for
  every change.
- **Comments.** Select text, comment, reply, resolve. Threads sit in the margin next to
  their text and stay attached while others edit around it.
- **Suggestions.** In *Suggesting* mode, typing marks text as inserted and deleting
  marks it as deleted instead of removing it. Editors accept or reject each suggestion,
  or all at once.
- **AI agents.** An agent has its own identity and token. Its edits always arrive as
  suggestions signed with its name; it cannot change text directly.
- **History.** Name versions, compare any version with now (coloured by author), and
  restore an old version. Restoring adds new steps; history is never cut.
- **Export.** Markdown (suggestions kept as CriticMarkup), HTML, JSON.

## AI agents

In a document, **Share → Create agent** makes an agent, adds it as a commenter and
shows its token once. The agent proposes edits as find/replace pairs:

```sh
curl -X POST http://localhost:8080/api/documents/<document id>/suggestions \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{"edits": [{"find": "teh", "replace": "the"}, {"find": "an old sentence.", "replace": ""}]}'
```

Each edit becomes one suggestion covering only the words that change. The reply lists
the suggestion ids and any `find` text that was not in the document (status 207 when
some were missing).

## Build on it

The document model, suggestion mode and tables are packages you can use without the rest,
and new blocks and marks are added as extensions. See [Building on entrelinha](docs/extensions.md)
and [`examples/agent-review`](examples/agent-review), which reviews a document with an
agent using only the packages. Experimental: these APIs will change.

## Identity

entrelinha speaks OpenID Connect (authorization code with PKCE) to any provider. Register
a client whose redirect URI is `<your address>/api/auth/callback`, then set
`PUBLIC_URL`, `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` on the `app`
service and remove the `dex` service.

## Develop

| Package | What it holds |
| --- | --- |
| `packages/schema` | Document model (`createKit`), validation, suggestion mode, agent edits, permissions, Markdown export. The server and the editor build the same kit, so the server validates exactly what the editor produces |
| `packages/ext-tables` | Tables, built as an extension |
| `packages/server` | Node.js server: HTTP API, WebSocket authority, OIDC login, PostgreSQL |
| `packages/web` | React + Vite editor on `@handlewithcare/react-prosemirror` |
| `e2e` | Browser tests (Playwright) |
| `examples/agent-review` | Using the packages on their own: an extension, an agent, a review |

With Node 26 and pnpm 12 installed:

```sh
pnpm install
pnpm check                       # build, typecheck, unit tests
pnpm --filter @entrelinha/web dev    # editor on :5173, API proxied to :3000
```

Without Node on the host, `scripts/dev` runs any command in a Node container:

```sh
scripts/dev pnpm install
scripts/dev pnpm check
```

### Tests

| What | Command |
| --- | --- |
| Unit tests | `scripts/dev pnpm test` |
| Integration (real PostgreSQL; creates and drops its own databases) | `docker compose up -d db && DEV_NETWORK=entrelinha_default DATABASE_URL=postgres://entrelinha:entrelinha@db:5432/entrelinha scripts/dev pnpm test` |
| Whole stack through the API, with real logins (`E2E_URL` is where entrelinha is) | `docker compose up -d && E2E_URL=http://localhost:8080 DEV_NETWORK=host scripts/dev pnpm --filter @entrelinha/server exec vitest run src/e2e.test.ts` |
| Browser (reads the address from `.env`) | `docker compose up -d && scripts/browser-test` (screenshots in `e2e/screenshots`) |
| The demo above (records on its own stack at `localhost:8095`, then removes it) | `scripts/record-demo` (writes `docs/demo/`) |

The suggestion mode and the authority have property tests: hundreds of random edit
sequences by several authors or clients, checking that documents stay valid, that
rejecting every suggestion restores the original, and that all clients converge.

`prosemirror-view` is pinned to the exact version `react-prosemirror` is built
against (see `pnpm-workspace.yaml`); upgrade both together.

## Known limits

- Suggestion mode tracks text. Splitting a paragraph while typing goes in directly;
  joining blocks, changing a block's type, formatting changes and deleting an image
  cannot be suggested (the editor says so and keeps the text unchanged).
- Images are stored on the server's disk; any logged-in user who has an image's id can
  fetch it.
- One server instance is what has been tested under load; several instances share
  steps through PostgreSQL `LISTEN/NOTIFY`, covered by integration tests only.

## License

[MIT](LICENSE)
