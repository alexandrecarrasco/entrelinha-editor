import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import type { Database } from "./db.js";

const up: Database = { query: async () => ({}), end: async () => {} };
const down: Database = {
  query: async () => {
    throw new Error("connection refused");
  },
  end: async () => {},
};

let close: (() => void) | undefined;
afterEach(() => close?.());

async function start(db: Database, staticDir?: string) {
  const server = createApp({ db, staticDir });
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
    const dir = await mkdtemp(path.join(os.tmpdir(), "margin-web-"));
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
