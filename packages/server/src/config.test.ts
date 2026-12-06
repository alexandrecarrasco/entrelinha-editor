import { describe, expect, it } from "vitest";
import { readConfig } from "./config.js";

describe("readConfig", () => {
  it("reads the database URL and defaults the port", () => {
    const config = readConfig({ DATABASE_URL: "postgres://x" });
    expect(config).toEqual({ port: 3000, databaseUrl: "postgres://x", staticDir: undefined });
  });

  it("refuses to start without a database", () => {
    expect(() => readConfig({})).toThrow(/DATABASE_URL/);
  });

  it("refuses a port that is not a number", () => {
    expect(() => readConfig({ DATABASE_URL: "postgres://x", PORT: "abc" })).toThrow(/PORT/);
  });
});
