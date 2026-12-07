import pg from "pg";
import { createPool, type Pool } from "./db.js";
import { migrate } from "./migrations.js";

export const databaseUrl = process.env.DATABASE_URL;

/**
 * A fresh, migrated database for one test file, dropped afterwards.
 * Needs DATABASE_URL pointing at a server where that user may create databases.
 */
export async function createTestDatabase(): Promise<{ pool: Pool; url: string; drop: () => Promise<void> }> {
  if (!databaseUrl) throw new Error("DATABASE_URL is not set");
  const name = `entrelinha_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const url = new URL(databaseUrl);
  url.pathname = `/${name}`;
  const pool = createPool(url.href);
  await migrate(pool);
  return {
    pool,
    url: url.href,
    async drop() {
      await pool.end();
      const admin = new pg.Client({ connectionString: databaseUrl });
      await admin.connect();
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}

export async function createUser(pool: Pool, name: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO users (oidc_issuer, oidc_subject, email, display_name) VALUES ('test', $1, $2, $1) RETURNING id",
    [name, `${name}@example.com`],
  );
  return rows[0]!.id;
}

export async function createDocument(pool: Pool, ownerId: string, title = "Test"): Promise<string> {
  const { createKit } = await import("@entrelinha/schema");
  const createEmptyDoc = (t: string) => createKit().createEmptyDoc(t);
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO documents (title, created_by) VALUES ($1, $2) RETURNING id",
    [title, ownerId],
  );
  const id = rows[0]!.id;
  await pool.query("INSERT INTO document_members VALUES ($1, $2, 'owner')", [id, ownerId]);
  await pool.query("INSERT INTO snapshots (document_id, version, doc) VALUES ($1, 0, $2)", [
    id,
    JSON.stringify(createEmptyDoc(title).toJSON()),
  ]);
  return id;
}
