import { describe, expect, it } from "vitest";
import { readConfig } from "./config.js";

describe("readConfig", () => {
  it("reads the database URL and defaults the port", () => {
    const config = readConfig({ DATABASE_URL: "postgres://x" });
    expect(config).toMatchObject({ port: 3000, databaseUrl: "postgres://x", publicUrl: "http://localhost:3000", oidc: undefined });
  });

  it("refuses to start without a database", () => {
    expect(() => readConfig({})).toThrow(/DATABASE_URL/);
  });

  it("reads the identity provider", () => {
    const config = readConfig({
      DATABASE_URL: "postgres://x",
      OIDC_ISSUER: "http://localhost:5556/dex/",
      OIDC_CLIENT_ID: "entrelinha",
      OIDC_CLIENT_SECRET: "s",
      OIDC_INTERNAL_URL: "http://dex:5556/dex",
    });
    expect(config.oidc).toEqual({
      issuer: "http://localhost:5556/dex",
      clientId: "entrelinha",
      clientSecret: "s",
      internalUrl: "http://dex:5556/dex",
    });
  });

  it("refuses an identity provider without client credentials", () => {
    expect(() => readConfig({ DATABASE_URL: "postgres://x", OIDC_ISSUER: "http://idp" })).toThrow(/OIDC_CLIENT_ID/);
  });

  it("refuses a port that is not a number", () => {
    expect(() => readConfig({ DATABASE_URL: "postgres://x", PORT: "abc" })).toThrow(/PORT/);
  });
});
