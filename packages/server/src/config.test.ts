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
      entraTenant: undefined,
    });
  });

  it("refuses an identity provider without client credentials", () => {
    expect(() => readConfig({ DATABASE_URL: "postgres://x", OIDC_ISSUER: "http://idp" })).toThrow(/OIDC_CLIENT_ID/);
  });

  it("sets up Microsoft Entra ID from the tenant, ahead of any other provider settings", () => {
    const config = readConfig({
      DATABASE_URL: "postgres://x",
      ENTRA_TENANT_ID: " 11111111-2222-3333-4444-55555555AAAA ",
      ENTRA_CLIENT_ID: "client",
      ENTRA_CLIENT_SECRET: "secret",
      OIDC_ISSUER: "http://localhost:5556/dex",
      OIDC_CLIENT_ID: "entrelinha",
      OIDC_CLIENT_SECRET: "s",
      OIDC_INTERNAL_URL: "http://dex:5556/dex",
    });
    expect(config.oidc).toEqual({
      issuer: "https://login.microsoftonline.com/11111111-2222-3333-4444-55555555aaaa/v2.0",
      clientId: "client",
      clientSecret: "secret",
      internalUrl: undefined,
      entraTenant: "11111111-2222-3333-4444-55555555aaaa",
    });
  });

  it("refuses an Entra tenant given by name, or without client credentials", () => {
    const base = { DATABASE_URL: "postgres://x", ENTRA_CLIENT_ID: "c", ENTRA_CLIENT_SECRET: "s" };
    expect(() => readConfig({ ...base, ENTRA_TENANT_ID: "common" })).toThrow(/ENTRA_TENANT_ID/);
    expect(() => readConfig({ ...base, ENTRA_TENANT_ID: "example.onmicrosoft.com" })).toThrow(/ENTRA_TENANT_ID/);
    expect(() => readConfig({ DATABASE_URL: "postgres://x", ENTRA_TENANT_ID: "11111111-2222-3333-4444-555555555555" })).toThrow(
      /ENTRA_CLIENT_ID/,
    );
  });

  it("refuses a port that is not a number", () => {
    expect(() => readConfig({ DATABASE_URL: "postgres://x", PORT: "abc" })).toThrow(/PORT/);
  });

  it("reads how long logins last and how much each person may upload", () => {
    expect(readConfig({ DATABASE_URL: "postgres://x" })).toMatchObject({ sessionDays: 30, uploadQuotaBytes: 1024 * 1024 * 1024 });
    const config = readConfig({ DATABASE_URL: "postgres://x", SESSION_DAYS: "1", UPLOAD_QUOTA_MB: "0" });
    expect(config).toMatchObject({ sessionDays: 1, uploadQuotaBytes: 0 });
    expect(() => readConfig({ DATABASE_URL: "postgres://x", SESSION_DAYS: "0" })).toThrow(/SESSION_DAYS/);
    expect(() => readConfig({ DATABASE_URL: "postgres://x", UPLOAD_QUOTA_MB: "lots" })).toThrow(/UPLOAD_QUOTA_MB/);
  });
});
