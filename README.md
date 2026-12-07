<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.png">
    <img alt="entrelinha: write together, review everything. AI suggests, people decide." src="docs/assets/banner-light.png" width="100%">
  </picture>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-16a34a"></a>
  <img alt="Status: MVP" src="https://img.shields.io/badge/status-MVP-f59e0b">
  <img alt="Self-hosted with Docker" src="https://img.shields.io/badge/self--hosted-docker%20compose-2563eb?logo=docker&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white">
  <img alt="ProseMirror" src="https://img.shields.io/badge/editor-ProseMirror-4f46e5">
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-steps%20as%20source%20of%20truth-336791?logo=postgresql&logoColor=white">
</p>

<p align="center">
  <a href="#see-it-in-a-newsroom">Demo</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-it-does">Features</a> ·
  <a href="#ai-agents">AI agents</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#build-on-it">Build on it</a>
</p>

**entrelinha** (Portuguese for "between the lines", where editors write their corrections)
is a collaborative editor for structured documents with review at the centre: real-time
editing, comments, suggestions, version history, and AI agents that can propose changes
but never make them. You host it; one command starts it.

> **Status: MVP.** Everything below works end to end and is covered by tests. Not yet
> released: expect changes.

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

## Quick start

```sh
git clone <this repository> entrelinha && cd entrelinha
docker compose up
```

Open <http://localhost:8080> and log in with a test account (password `password`):

| Account | Try it as |
| --- | --- |
| `alice@example.com` | Owner: create documents, share them, create AI agents |
| `bob@example.com` | Editor: type, suggest, accept and reject |
| `carol@example.com` | Commenter or viewer: see what each role can and cannot do |

Each person's first login creates a welcome document with a suggestion and a comment
already in it.

<p align="center">
  <img alt="The welcome document: a suggestion from the guide, a comment thread, a table of test accounts" src="docs/demo/still-welcome.png" width="720">
</p>

## Configuration

Needs Docker with Compose. The test accounts live in [Dex](https://dexidp.io), a local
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
| `SESSION_DAYS` | `30` | How long a login lasts before the person has to log in again |
| `UPLOAD_QUOTA_MB` | `1024` | How much each person's uploaded images may take on the server; `0` for no limit |
| `PUBLIC_URL` | built from the host and port above | The full address people type, when it is HTTPS or a name |
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET` | unset | Log in with Microsoft Entra ID; see [Identity](#identity) |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | local Dex | Any other identity provider |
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

| | |
| --- | --- |
| 🧱 **Structured documents** | One title, then paragraphs, headings, lists, quotes, code, callouts, images, rules and tables. The schema decides what can go where, and the server checks every change against the same schema the editor uses. |
| ⚡ **Real-time editing** | Everyone types at once and sees each other's cursor. The server orders every change, checks it and stores it before anyone else sees it. |
| ✍️ **Suggestions** | In *Suggesting* mode, typing marks text as inserted and deleting marks it as deleted. Accept or reject each one, or all at once. |
| 💬 **Comments** | Select text, comment, reply, resolve. Threads sit in the margin next to their words and stay attached while others edit around them. |
| 🤖 **AI agents that only suggest** | An agent has its own identity and token. Its edits always arrive as suggestions signed with its name; the server refuses anything else. |
| 🕰️ **History** | Name versions, compare any two (coloured by author), restore an old one. Restoring adds new steps: history is never cut. |
| 🔐 **Roles** | Owner, editor, commenter, viewer, per document, checked on the server for every change. Share by picking people by name, even before their first login. Login through any OpenID Connect provider. |
| 📤 **Export** | Markdown (suggestions kept as CriticMarkup), HTML, JSON. |
| 🧩 **Extensions** | New blocks and marks plug in from outside; tables are the first. See [Build on it](#build-on-it). |

<p align="center">
  <img alt="Sharing a document with people and creating an AI agent with its own token" src="docs/demo/still-share.png" width="720">
</p>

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

**Revoke**, next to an agent in the Share dialog, ends it for good: its token stops working
at once and it leaves every document. What it already suggested stays under its name.

### Connect your own assistant (MCP)

entrelinha is also a [Model Context Protocol](https://modelcontextprotocol.io) server, so
Claude or any other assistant that speaks MCP can work on your documents. In the account
menu (your avatar, top right), choose **Connect an AI assistant** and create a token. In
Claude Code, for example:

```sh
claude mcp add --transport http entrelinha https://docs.example.org/api/mcp \
  --header "Authorization: Bearer <token>"
```

The assistant then acts as your personal agent, named after you ("Ana Sousa · Agent"):

- It sees the documents you can see, without being added to each one.
- It can read, write and comment (`list_documents`, `read_document`, `suggest_content`,
  `suggest_edits`, `list_comments`, `add_comment`, `reply_to_comment`). What it writes is
  always a suggestion: `suggest_content` drafts new content from Markdown (headings, lists,
  quotes, callouts, code, rules, tables, bold, italic, links), and `suggest_edits` changes
  existing text or its formatting. Rejecting drafted content removes its words and leaves
  the empty blocks to delete. Where you are a
  viewer it can only read. It can never change text directly, share, restore or delete,
  whatever your own role is.
- Its token works for `SESSION_DAYS` after your last login, so someone who can no longer
  log in loses their agent too. **Disconnect** in the same dialog ends it at once.

The assistant must be able to reach entrelinha's address. An assistant running on your
computer (Claude Code, a desktop app) reaches an address on your network; one running at
its provider (a web chat) needs entrelinha on a public `https` address, and may ask for a
login method (OAuth) that entrelinha does not offer yet. A named agent's token works at
`/api/mcp` too, for the documents that agent was added to.

## How it works

```mermaid
flowchart LR
  subgraph Browser["Browser (React + ProseMirror)"]
    E["Editor<br/>suggestion mode, margin, history"]
  end
  A["AI agent<br/>(bearer token)"]
  subgraph Server["entrelinha server (Node.js)"]
    H["WebSocket hub"]
    R["HTTP API"]
    AU["Authority<br/>orders and validates every step"]
  end
  DB[("PostgreSQL<br/>steps, snapshots,<br/>comments, versions")]
  IDP["OpenID Connect<br/>provider (Dex)"]

  E <-- "steps, presence" --> H
  E -- "comments, versions, sharing" --> R
  A -- "find / replace edits" --> R
  H --> AU
  R --> AU
  AU -- "one writer per version" --> DB
  R -. "login" .-> IDP
```

- **One source of truth.** Every change is a ProseMirror *step*, stored in order with its
  author. Documents, history and comparisons are rebuilt from steps; snapshots only save time.
- **The server decides.** Each step is checked against the document schema and the
  sender's role before it is stored. An agent's edits are turned into suggestions on the
  server, so there is no way for it to change text directly.
- **Same model everywhere.** The editor and the server build the same *kit* (core plus
  extensions) from `@entrelinha/schema`, so what one accepts the other accepts.

## Build on it

The document model, suggestion mode and tables are packages you can use without the rest,
and new blocks and marks are added as extensions. See [Building on entrelinha](docs/extensions.md)
and [`examples/agent-review`](examples/agent-review), which reviews a document with an
agent using only the packages. Experimental: these APIs will change.

## Identity

Out of the box, entrelinha logs people in through a local test provider (Dex). For real
use, connect your own.

### Microsoft Entra ID

For a step-by-step walkthrough, including HTTPS and common errors, see
[docs/entra-id.md](docs/entra-id.md).

1. In the [Entra admin center](https://entra.microsoft.com), go to **App registrations >
   New registration**. Choose *Accounts in this organizational directory only*, and add a
   **Web** redirect URI: `http://localhost:8080/api/auth/callback` (or
   `https://<your address>/api/auth/callback`).
2. Under **Certificates & secrets**, create a client secret.
3. Put three lines in `.env`, next to `docker-compose.yml`, and run `docker compose up -d`:

   ```sh
   ENTRA_TENANT_ID=<Directory (tenant) ID>
   ENTRA_CLIENT_ID=<Application (client) ID>
   ENTRA_CLIENT_SECRET=<the secret's value>
   ```

That is all: no optional claims or extra permissions to set up. Anyone in your directory
can now log in, and their account is created on first login. To let in only some people,
open **Enterprise apps > your app > Properties**, set *Assignment required* to *Yes*, and
pick them under *Users and groups*.

Good to know:

- `http://localhost` works only for a browser on the machine that runs entrelinha. For a
  team, serve entrelinha over HTTPS, set `PUBLIC_URL=https://<your address>` in `.env`, and
  register that address's redirect URI. Entra accepts plain `http` for `localhost` only.
- In the Share dialog, typing a name or address suggests people who have logged in. With the
  optional directory permission ([docs/entra-id.md](docs/entra-id.md#optional-pick-anyone-in-the-organisation)),
  it suggests everyone in the directory too.
- A document can be shared with someone who has never logged in: the share waits, and
  becomes theirs at their first login. They are recognised by their email, or by their
  sign-in name when the account has no mailbox.
- The local test provider keeps running but is no longer used; you may delete the `dex`
  service from `docker-compose.yml`.
- Blocking someone in Entra stops new logins. A session they already have stays valid
  until it expires (`SESSION_DAYS`, 30 by default; lower it to shorten that wait).

### Any other OpenID Connect provider

Register a client whose redirect URI is `<your address>/api/auth/callback` (authorization
code with PKCE), then set in `.env`:

```sh
PUBLIC_URL=https://<your address>
OIDC_ISSUER=<the provider's issuer URL>
OIDC_CLIENT_ID=<client id>
OIDC_CLIENT_SECRET=<client secret>
OIDC_INTERNAL_URL=<the same issuer URL>
```

### Rules that always apply

- `PUBLIC_URL` must be the address people type: live connections from any other page are
  refused.
- Sharing by email looks only among accounts of the current provider, and only at an
  address something vouches for: the provider's `email_verified`, Microsoft's `xms_edov`,
  or the provider being a single organisation's Entra ID directory. If two accounts still
  share an email, sharing asks for it to be resolved instead of guessing.
- Accounts belong to a provider: after switching provider, people get new accounts, and
  documents made under the old one are not visible to them.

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
| The demo and the page images (records on its own stack at `localhost:8095`, then removes it) | `scripts/record-demo` (writes `docs/demo/` and `docs/assets/`) |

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
