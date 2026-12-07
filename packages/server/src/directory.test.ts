import { describe, expect, it } from "vitest";
import { createEntraDirectory, DirectoryUnavailable } from "./directory.js";

/** A stand-in for Microsoft: hands out a token, then answers Graph requests from `users`. */
function fakeMicrosoft(users: object[], graphStatus = 200) {
  const calls: Array<{ url: string; auth: string | null }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
    if (url.startsWith("https://login.microsoftonline.com/")) {
      return Response.json({ access_token: "token-1", expires_in: 3600 });
    }
    if (graphStatus !== 200) return Response.json({ error: { code: "Authorization_RequestDenied" } }, { status: graphStatus });
    if (url.includes("/users?")) return Response.json({ value: users });
    const id = decodeURIComponent(new URL(url).pathname.split("/").pop()!);
    const user = (users as Array<{ id: string }>).find((u) => u.id === id);
    return user ? Response.json(user) : Response.json({}, { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const settings = { tenant: "11111111-2222-3333-4444-555555555555", clientId: "client", clientSecret: "secret" };

describe("Entra directory", () => {
  it("finds people by the start of their name or address, with one token for many requests", async () => {
    const { fetchImpl, calls } = fakeMicrosoft([
      { id: "a", displayName: "Ana Sousa", mail: "ana@example.org", userPrincipalName: "ana.sousa@example.org" },
      { id: "b", displayName: "Bruno", mail: null, userPrincipalName: "bruno@example.org" },
      { id: "c", displayName: null, mail: null, userPrincipalName: "no-address" },
    ]);
    const directory = createEntraDirectory(settings, fetchImpl);
    expect(await directory.search("an")).toEqual([
      { id: "a", name: "Ana Sousa", email: "ana@example.org" },
      // No mailbox: the sign-in name is the address, as it is when they log in.
      { id: "b", name: "Bruno", email: "bruno@example.org" },
      { id: "c", name: "c", email: null },
    ]);
    await directory.search("br");

    expect(calls.filter((c) => c.url.includes("login.microsoftonline.com")).length).toBe(1);
    expect(calls[0]!.url).toContain(settings.tenant);
    const search = new URL(calls[1]!.url);
    expect(calls[1]!.auth).toBe("Bearer token-1");
    expect(search.searchParams.get("$filter")).toContain("startswith(displayName,'an')");
    expect(search.searchParams.get("$filter")).toContain("startswith(userPrincipalName,'an')");
  });

  it("keeps a quote in the search from ending the filter", async () => {
    const { fetchImpl, calls } = fakeMicrosoft([]);
    await createEntraDirectory(settings, fetchImpl).search("o'brien') or (true");
    expect(new URL(calls[1]!.url).searchParams.get("$filter")).toContain("startswith(displayName,'o''brien'') or (true')");
  });

  it("looks one person up, and says when there is no such person", async () => {
    const { fetchImpl } = fakeMicrosoft([{ id: "a", displayName: "Ana", mail: "ana@example.org" }]);
    const directory = createEntraDirectory(settings, fetchImpl);
    expect(await directory.get("a")).toEqual({ id: "a", name: "Ana", email: "ana@example.org" });
    expect(await directory.get("zzz")).toBeNull();
  });

  it("fails clearly when the permission has not been granted", async () => {
    const { fetchImpl } = fakeMicrosoft([], 403);
    await expect(createEntraDirectory(settings, fetchImpl).search("an")).rejects.toThrow(DirectoryUnavailable);
  });
});
