import type pg from "pg";

/**
 * Schema migrations, applied in order and recorded in schema_migrations.
 * Never edit a migration that has shipped; add a new one.
 */
export const MIGRATIONS: Array<{ id: number; name: string; sql: string }> = [
  {
    id: 1,
    name: "initial",
    sql: /* sql */ `
      CREATE TABLE users (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        kind          text NOT NULL DEFAULT 'person' CHECK (kind IN ('person', 'agent')),
        oidc_issuer   text,
        oidc_subject  text,
        email         text,
        display_name  text NOT NULL,
        -- Agents authenticate with a bearer token; only its SHA-256 is stored.
        token_hash    text UNIQUE,
        created_by    uuid REFERENCES users(id),
        created_at    timestamptz NOT NULL DEFAULT now(),
        UNIQUE (oidc_issuer, oidc_subject),
        CHECK ((kind = 'person') = (oidc_subject IS NOT NULL)),
        CHECK ((kind = 'agent') = (token_hash IS NOT NULL))
      );
      CREATE INDEX users_email ON users (lower(email));

      CREATE TABLE sessions (
        id          text PRIMARY KEY,
        user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at  timestamptz NOT NULL
      );

      CREATE TABLE documents (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        title       text NOT NULL DEFAULT '',
        created_by  uuid NOT NULL REFERENCES users(id),
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE document_members (
        document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role        text NOT NULL CHECK (role IN ('owner', 'editor', 'commenter', 'viewer')),
        PRIMARY KEY (document_id, user_id)
      );
      CREATE INDEX document_members_user ON document_members (user_id);

      -- The source of truth. Step n turns version n-1 into version n.
      -- The primary key lets exactly one writer win each version.
      CREATE TABLE steps (
        document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        version     integer NOT NULL CHECK (version > 0),
        step        jsonb NOT NULL,
        user_id     uuid NOT NULL REFERENCES users(id),
        client_id   text NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (document_id, version)
      );

      -- Materialised documents; any of them can be rebuilt from steps.
      CREATE TABLE snapshots (
        document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        version     integer NOT NULL CHECK (version >= 0),
        doc         jsonb NOT NULL,
        created_at  timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (document_id, version)
      );

      CREATE TABLE comment_threads (
        id          uuid PRIMARY KEY,
        document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        created_by  uuid NOT NULL REFERENCES users(id),
        created_at  timestamptz NOT NULL DEFAULT now(),
        resolved_at timestamptz,
        resolved_by uuid REFERENCES users(id)
      );
      CREATE INDEX comment_threads_document ON comment_threads (document_id);

      CREATE TABLE comments (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        thread_id   uuid NOT NULL REFERENCES comment_threads(id) ON DELETE CASCADE,
        user_id     uuid NOT NULL REFERENCES users(id),
        body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
        created_at  timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX comments_thread ON comments (thread_id, created_at);

      CREATE TABLE named_versions (
        document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        version     integer NOT NULL,
        name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
        created_by  uuid NOT NULL REFERENCES users(id),
        created_at  timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (document_id, version)
      );

      CREATE TABLE assets (
        id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        content_type text NOT NULL,
        size         integer NOT NULL,
        created_by   uuid NOT NULL REFERENCES users(id),
        created_at   timestamptz NOT NULL DEFAULT now()
      );
    `,
  },
  {
    id: 2,
    name: "agent revocation, upload quota, session cleanup",
    sql: /* sql */ `
      -- A revoked agent keeps its row (its steps and comments point at it) but cannot log in.
      ALTER TABLE users ADD COLUMN revoked_at timestamptz;
      CREATE INDEX assets_created_by ON assets (created_by);
      CREATE INDEX sessions_expires_at ON sessions (expires_at);
    `,
  },
  {
    id: 3,
    name: "sharing with people who have not logged in yet",
    sql: /* sql */ `
      -- A share waiting for its person's first login, when it becomes a document_members row.
      -- They are recognised by their address (lower case) or, with a directory, by its id.
      CREATE TABLE pending_members (
        document_id  uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        email        text NOT NULL CHECK (email = lower(email)),
        oidc_issuer  text NOT NULL,
        directory_id text,
        display_name text,
        role         text NOT NULL CHECK (role IN ('editor', 'commenter', 'viewer')),
        invited_by   uuid NOT NULL REFERENCES users(id),
        created_at   timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (document_id, email)
      );
      CREATE INDEX pending_members_email ON pending_members (email);
      CREATE INDEX pending_members_directory ON pending_members (directory_id) WHERE directory_id IS NOT NULL;
    `,
  },
  {
    id: 4,
    name: "personal agents",
    sql: /* sql */ `
      -- A person's own agent: it goes where they go, to read, suggest and comment. One each.
      ALTER TABLE users ADD COLUMN personal_of uuid REFERENCES users(id) ON DELETE CASCADE;
      CREATE UNIQUE INDEX users_personal_of ON users (personal_of) WHERE personal_of IS NOT NULL;
      ALTER TABLE users ADD CONSTRAINT personal_agents_are_agents CHECK (personal_of IS NULL OR kind = 'agent');
      -- Its token ends this long after its person last logged in; a named agent's never does.
      ALTER TABLE users ADD COLUMN token_expires_at timestamptz;
    `,
  },
];

export async function migrate(pool: pg.Pool): Promise<number[]> {
  const client = await pool.connect();
  try {
    // One migrator at a time, even with several server instances starting together.
    await client.query("SELECT pg_advisory_lock(727274)");
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (id integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    const { rows } = await client.query<{ id: number }>("SELECT id FROM schema_migrations");
    const done = new Set(rows.map((r) => r.id));
    const applied: number[] = [];
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      await client.query("BEGIN");
      try {
        await client.query(m.sql);
        await client.query("INSERT INTO schema_migrations (id, name) VALUES ($1, $2)", [m.id, m.name]);
        await client.query("COMMIT");
        applied.push(m.id);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
    return applied;
  } finally {
    await client.query("SELECT pg_advisory_unlock(727274)").catch(() => {});
    client.release();
  }
}
