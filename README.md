# margin

Collaborative structured documents with review at the centre: real-time editing,
comments, suggestions and version history, built on ProseMirror and hosted by
whoever uses it.

> Status: phase 1 of 8 (foundations). Nothing to edit yet.

## Run it

Needs Docker with Compose.

```sh
docker compose up
```

Open <http://localhost:8080>. The page shows whether the server reaches the
database. Data lives in the `pgdata` volume; `docker compose down -v` deletes it.

| Variable | Default | Meaning |
| --- | --- | --- |
| `MARGIN_PORT` | `8080` | Port on this machine (bound to 127.0.0.1) |
| `POSTGRES_PASSWORD` | `margin` | Database password; set your own outside local testing |

## Develop

The repository has three packages:

| Package | What it holds |
| --- | --- |
| `packages/schema` | The document schema, imported by both others so the server validates exactly what the editor produces |
| `packages/server` | Node.js server: HTTP API, later the WebSocket authority, and the built web app |
| `packages/web` | React + Vite editor |

With Node 26 and pnpm 12 installed:

```sh
pnpm install
pnpm check            # build, typecheck, test
pnpm --filter @margin/web dev
```

Without Node on the host, `scripts/dev` runs any command in a Node container:

```sh
scripts/dev pnpm install
scripts/dev pnpm check
```

Tests that need PostgreSQL run when `DATABASE_URL` is set; with the Compose
stack up:

```sh
DEV_NETWORK=margin_default DATABASE_URL=postgres://margin:margin@db:5432/margin \
  scripts/dev pnpm test
```

## License

[MIT](LICENSE)
