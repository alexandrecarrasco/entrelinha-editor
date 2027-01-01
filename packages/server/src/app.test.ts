import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";

type Db = { query: (sql: string) => Promise<unknown> };
const up: Db = { query: async () => ({}) };
const down: Db = {
  query: async () => {
    throw new Error("connection refused");
  },
};

let close: (() => void) | undefined;
afterEach(() => close?.());

async function start(db: Db, staticDir?: string) {
  const server = createApp({ db: db as never, staticDir });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  close = () => server.close();
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

describe("health", () => {
  it("reports ok when the database answers", async () => {
    const res = await fetch(`${await start(up)}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", database: "ok" });
  });

  it("reports 503 when the database is down", async () => {
    const res = await fetch(`${await start(down)}/api/health`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "degraded", database: "unavailable" });
  });
});

describe("static files", () => {
  async function webBuild() {
    const dir = await mkdtemp(path.join(os.tmpdir(), "entrelinha-web-"));
    await mkdir(path.join(dir, "assets"));
    await writeFile(path.join(dir, "index.html"), "<h1>index</h1>");
    await writeFile(path.join(dir, "assets", "app.js"), "console.log(1)");
    return dir;
  }

  it("serves files from the web build", async () => {
    const res = await fetch(`${await start(up, await webBuild())}/assets/app.js`);
    expect(res.headers.get("content-type")).toMatch(/javascript/);
    expect(await res.text()).toBe("console.log(1)");
  });

  it("falls back to index.html for app routes", async () => {
    const res = await fetch(`${await start(up, await webBuild())}/documents/123`);
    expect(await res.text()).toBe("<h1>index</h1>");
  });

  it("never serves files outside the web build", async () => {
    const res = await fetch(`${await start(up, await webBuild())}/%2e%2e/%2e%2e/etc/passwd`);
    expect(await res.text()).not.toMatch(/root:/);
  });

  it("answers unknown API routes with 404, not the app", async () => {
    const res = await fetch(`${await start(up, await webBuild())}/api/nope`);
    expect(res.status).toBe(404);
  });
});

describe("malformed addresses", () => {
  it("answers 400 to a WebSocket upgrade it cannot parse, and keeps running", async () => {
    const base = await start(up);
    const { port } = new URL(base);
    const net = await import("node:net");
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(Number(port), "127.0.0.1", () => {
        socket.write("GET //[ HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
      });
      let data = "";
      socket.on("data", (chunk) => (data += chunk));
      socket.on("end", () => resolve(data));
      socket.on("error", reject);
    });
    expect(reply).toMatch(/^HTTP\/1.1 400/);
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
  });
});

describe("WebSocket requests", () => {
  it("survive a connection cut while they are being looked at", async () => {
    let taken: import("node:stream").Duplex | undefined;
    const server = createApp({ db: up as never, staticDir: undefined, upgrade: (_req, socket) => void (taken = socket) });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    close = () => server.close();
    const client = net.connect((server.address() as AddressInfo).port, "127.0.0.1");
    client.on("error", () => {});
    client.write("GET /api/ws HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
    await expect.poll(() => taken).toBeDefined();

    // With nobody listening for the error, this would be an uncaught exception.
    const error = new Promise<NodeJS.ErrnoException>((resolve) => taken!.prependOnceListener("error", resolve));
    expect(taken!.listenerCount("error")).toBeGreaterThan(1);
    client.resetAndDestroy();
    expect((await error).code).toBe("ECONNRESET");
    await expect.poll(() => taken!.destroyed).toBe(true);
  });
});
