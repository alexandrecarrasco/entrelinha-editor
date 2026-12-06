import { describe, expect, it } from "vitest";
import { createDatabase, isDatabaseReachable } from "./db.js";

// Runs only when a real PostgreSQL is available (CI, or DATABASE_URL set locally).
const url = process.env.DATABASE_URL;

describe.skipIf(!url)("PostgreSQL", () => {
  it("is reachable", async () => {
    const db = createDatabase(url!);
    try {
      expect(await isDatabaseReachable(db)).toBe(true);
    } finally {
      await db.end();
    }
  });
});
