import pg from "pg";

/** The part of a pg pool the server uses; tests pass a stand-in. */
export interface Database {
  query(sql: string): Promise<unknown>;
  end(): Promise<void>;
}

export function createDatabase(url: string): Database {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  // An idle connection dropped by PostgreSQL (restart, network) emits "error" on the pool.
  // Unhandled, it crashes the process; the next query simply opens a new connection.
  pool.on("error", (error) => {
    console.error("database connection lost:", error.message);
  });
  return pool;
}

export async function isDatabaseReachable(db: Database): Promise<boolean> {
  try {
    await db.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}
