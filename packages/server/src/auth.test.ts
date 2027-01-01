import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { emailFromClaims, loginErrorCode, OidcLogin, safeReturnTo } from "./auth.js";
import { readConfig } from "./config.js";

describe("loginErrorCode", () => {
  it("passes on the provider's code and nothing else", () => {
    expect(loginErrorCode({ error: "access_denied", error_description: "AADSTS50105: <b>not assigned</b>" })).toBe("access_denied");
    expect(loginErrorCode({ error: "<script>" })).toBe("failed");
    expect(loginErrorCode(new Error("state mismatch"))).toBe("failed");
    expect(loginErrorCode(null)).toBe("failed");
  });
});

describe("safeReturnTo", () => {
  it("keeps paths on this site", () => {
    expect(safeReturnTo("/")).toBe("/");
    expect(safeReturnTo("/d/123?x=1#top")).toBe("/d/123?x=1#top");
  });

  it.each([
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    "evil.example",
    "",
  ])("sends %j home instead", (value) => {
    expect(safeReturnTo(value)).toBe("/");
  });
});

describe("emailFromClaims", () => {
  const entra = "https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0";

  it("keeps an address the provider says is verified", () => {
    expect(emailFromClaims({ iss: "http://idp", email: "a@example.com", email_verified: true })).toBe("a@example.com");
    expect(emailFromClaims({ iss: "http://idp", email: "a@example.com", xms_edov: true })).toBe("a@example.com");
  });

  it("drops an address nobody vouches for", () => {
    expect(emailFromClaims({ iss: "http://idp", email: "a@example.com" })).toBeNull();
    expect(emailFromClaims({ iss: "http://idp", email: "a@example.com", email_verified: "true" })).toBeNull();
    expect(emailFromClaims({ iss: "http://idp", preferred_username: "a@example.com" })).toBeNull();
    expect(emailFromClaims({ iss: "http://idp", email: "not an address", email_verified: true })).toBeNull();
  });

  it("trusts one organisation's Entra ID directory, with the sign-in name as a fallback", () => {
    expect(emailFromClaims({ iss: entra, email: "a@example.com", preferred_username: "a.b@example.com" })).toBe("a@example.com");
    expect(emailFromClaims({ iss: entra, preferred_username: "a.b@example.com" })).toBe("a.b@example.com");
    expect(emailFromClaims({ iss: entra, preferred_username: "+351900000000" })).toBeNull();
    expect(emailFromClaims({ iss: entra })).toBeNull();
  });

  it("does not extend that trust to personal Microsoft accounts or look-alike issuers", () => {
    const consumer = "https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0";
    expect(emailFromClaims({ iss: consumer, email: "a@example.com" })).toBeNull();
    expect(emailFromClaims({ iss: "https://login.microsoftonline.com/common/v2.0", email: "a@example.com" })).toBeNull();
    expect(emailFromClaims({ iss: `https://evil.example/${entra}`, email: "a@example.com" })).toBeNull();
    expect(emailFromClaims({ iss: entra.replace("https://login.", "https://xlogin."), email: "a@example.com" })).toBeNull();
  });
});

describe("finding the provider", () => {
  it("works whether or not its address ends in a slash", async () => {
    for (const ending of ["", "/"]) {
      let issuer = "";
      const provider = http.createServer((_req, res) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ issuer, authorization_endpoint: `${issuer}auth`, token_endpoint: `${issuer}token`, response_types_supported: ["code"] }));
      });
      await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
      const address = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/application/app`;
      issuer = address + ending;
      const config = readConfig({ DATABASE_URL: "unused", OIDC_ISSUER: `${address}/`, OIDC_CLIENT_ID: "id", OIDC_CLIENT_SECRET: "secret" });
      let location = "";
      const res = { writeHead: (_status: number, headers: { location: string }) => void (location = headers.location), end: () => {} };
      try {
        await new OidcLogin(undefined as never, config).start(res as never, "/");
      } finally {
        provider.close();
      }
      expect(location).toContain(`${issuer}auth?`);
    }
  });
});
