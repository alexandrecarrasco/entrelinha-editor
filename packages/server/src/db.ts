import pg from "pg";

export type Pool = pg.Pool;
export type Client = pg.PoolClient;

export function createPool(url: string): pg.Pool {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  // An idle connection dropped by PostgreSQL (restart, network) emits "error" on the pool.
  // Unhandled, it crashes the process; the next query simply opens a new connection.
  pool.on("error", (error) => {
    console.error("database connection lost:", error.message);
  });
  return pool;
}

export async function isDatabaseReachable(pool: Pick<pg.Pool, "query">): Promise<boolean> {
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}

/** Runs `fn` in a transaction; commits if it returns, rolls back if it throws. */
export async function transaction<T>(pool: pg.Pool, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string })?.code === "23505";
}
