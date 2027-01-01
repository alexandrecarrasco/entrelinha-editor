import { createKit } from "@entrelinha/schema";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createApp } from "./app.js";
import { createSession, OidcLogin } from "./auth.js";
import { readConfig } from "./config.js";
import { EXTENSIONS } from "./extensions.js";
import { createHub } from "./hub.js";
import { createRouter } from "./routes.js";
import { createDocument, createTestDatabase, createUser, databaseUrl } from "./test-db.js";

const kit = createKit(EXTENSIONS);
type Headers = Record<string, string>;
type Message = { type: string; message?: string; fatal?: boolean };

describe.skipIf(!databaseUrl)("connections whose login or token ends", () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let made: ReturnType<typeof createHub>;
  /** Looks for expired logins often; the other one only acts on what it is told. */
  let sweeping: ReturnType<typeof createHub>;
  const servers: Array<ReturnType<typeof createApp>> = [];
  let base: string;
  let sweepingBase: string;
  let alice: string;
  let documentId: string;

  async function serve(hub: ReturnType<typeof createHub>) {
    const config = readConfig({ DATABASE_URL: db.url });
    const api = createRouter({
      pool: db.pool,
      authority: hub.authority,
      hub: hub.hub,
      login: new OidcLogin(db.pool, config),
      assetsDir: "unused",
    });
    const server = createApp({ db: db.pool, staticDir: undefined, api, upgrade: hub.hub.handleUpgrade });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  beforeAll(async () => {
    db = await createTestDatabase();
    made = createHub(db.pool, db.url, kit);
    sweeping = createHub(db.pool, db.url, kit, { accessCheckMs: 50 });
    base = await serve(made);
    sweepingBase = await serve(sweeping);
    alice = await createUser(db.pool, "alice");
    documentId = await createDocument(db.pool, alice);
  });
  afterAll(async () => {
    await made?.hub.close();
    await sweeping?.hub.close();
    for (const server of servers) server.close();
    await db?.drop();
  });

  const login = async (): Promise<Headers> => ({ cookie: (await createSession(db.pool, alice, false)).split(";")[0]! });
  const call = (as: Headers, method: string, url: string) => fetch(base + url, { method, headers: as });
  const agentToken = async (as: Headers): Promise<Headers> => {
    const { token } = (await (await call(as, "POST", "/api/personal-agent/token")).json()) as { token: string };
    return { authorization: `Bearer ${token}` };
  };

  async function open(as: Headers, address = base) {
    const socket = new WebSocket(`${address.replace("http", "ws")}/api/ws`, { headers: as });
    const got: Message[] = [];
    let closed = false;
    socket.on("message", (data) => got.push(JSON.parse(String(data)) as Message));
    socket.on("close", () => (closed = true));
    await new Promise((resolve, reject) => socket.once("open", resolve).once("error", reject));
    socket.send(JSON.stringify({ type: "join", document_id: documentId }));
    await expect.poll(() => got[0]?.type).toBe("init");
    return { socket, got, isClosed: () => closed };
  }
  async function expectEnded(connection: Awaited<ReturnType<typeof open>>) {
    await expect.poll(connection.isClosed).toBe(true);
    expect(connection.got.at(-1)).toMatchObject({ type: "error", fatal: true });
  }

  it("close at logout, on every instance, and leave the person's other logins open", async () => {
    const [one, other] = [await login(), await login()];
    const here = await open(one);
    const elsewhere = await open(one, sweepingBase);
    const stays = await open(other);
    expect((await call(one, "POST", "/api/auth/logout")).status).toBe(204);
    await expectEnded(here);
    await expectEnded(elsewhere);
    expect((await call(other, "GET", "/api/me")).status).toBe(200);
    stays.socket.send(JSON.stringify({ type: "ping" }));
    await expect.poll(() => stays.got.at(-1)?.type).toBe("pong");
    stays.socket.close();
  });

  it("close when a personal agent's token is replaced or turned off", async () => {
    const person = await login();
    const first = await open(await agentToken(person));
    const second = await agentToken(person);
    await expectEnded(first);
    const connection = await open(second);
    expect((await call(person, "DELETE", "/api/personal-agent")).status).toBe(204);
    await expectEnded(connection);
  });

  it("close when a login expires", async () => {
    const connection = await open(await login(), sweepingBase);
    await db.pool.query("UPDATE sessions SET expires_at = now() - interval '1 minute'");
    await expectEnded(connection);
  });

  it("store nothing sent after the login ended", async () => {
    const connection = await open(await login());
    // Ended without telling the hub: the check on each change is what stops it.
    await db.pool.query("DELETE FROM sessions");
    const before = (await made.authority.current(documentId)).version;
    const step = { stepType: "replace", from: 1, to: 1, slice: { content: [{ type: "text", text: "late" }] } };
    connection.socket.send(JSON.stringify({ type: "steps", version: before, steps: [step] }));
    await expectEnded(connection);
    expect((await made.authority.current(documentId)).version).toBe(before);
  });

  it("do not keep a document in memory when closed while it opens", async () => {
    const as = await login();
    for (let i = 0; i < 10; i++) {
      const socket = new WebSocket(`${base.replace("http", "ws")}/api/ws`, { headers: as });
      await new Promise((resolve, reject) => socket.once("open", resolve).once("error", reject));
      socket.send(JSON.stringify({ type: "join", document_id: documentId }));
      socket.terminate();
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    await expect.poll(() => made.authority.loadedCount).toBe(0);
  });
});
