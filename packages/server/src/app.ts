import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { isDatabaseReachable, type Database } from "./db.js";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

export interface AppOptions {
  db: Database;
  staticDir: string | undefined;
}

export function createApp({ db, staticDir }: AppOptions): http.Server {
  return http.createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      console.error(error);
      if (!res.headersSent) sendJson(res, 500, { error: "internal_error" });
      else res.end();
    });
  });

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (url.pathname === "/api/health") {
      const database = (await isDatabaseReachable(db)) ? "ok" : "unavailable";
      const ok = database === "ok";
      sendJson(res, ok ? 200 : 503, { status: ok ? "ok" : "degraded", database });
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: "not_found" });
      return;
    }

    if (staticDir && (req.method === "GET" || req.method === "HEAD")) {
      await serveStatic(staticDir, url.pathname, res);
      return;
    }

    sendJson(res, 404, { error: "not_found" });
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

/** Serves a file from the web build; unknown paths get index.html (client-side routing). */
async function serveStatic(root: string, pathname: string, res: http.ServerResponse) {
  const base = path.resolve(root);
  let file = path.resolve(base, "." + decodeURIComponent(pathname));
  if (file !== base && !file.startsWith(base + path.sep)) {
    sendJson(res, 404, { error: "not_found" });
    return;
  }
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) file = path.join(base, "index.html");

  const type = CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream";
  res.writeHead(200, { "content-type": type });
  createReadStream(file).on("error", () => res.destroy()).pipe(res);
}
