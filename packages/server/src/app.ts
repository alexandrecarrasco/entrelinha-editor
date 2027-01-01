import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { isDatabaseReachable, type Pool } from "./db.js";
import { HttpError, sendJson } from "./http.js";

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

export type ApiHandler = (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => Promise<boolean>;
export type UpgradeHandler = (req: http.IncomingMessage, socket: import("node:stream").Duplex, head: Buffer) => void;

export interface AppOptions {
  db: Pick<Pool, "query">;
  staticDir: string | undefined;
  api?: ApiHandler;
  upgrade?: UpgradeHandler;
}

export function createApp({ db, staticDir, api, upgrade }: AppOptions): http.Server {
  const server = http.createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (error instanceof HttpError) {
        if (!res.headersSent) sendJson(res, error.status, { error: error.code, message: error.message });
        else res.end();
        return;
      }
      console.error(error);
      if (!res.headersSent) sendJson(res, 500, { error: "internal_error" });
      else res.end();
    });
  });

  server.on("upgrade", (req, socket, head) => {
    // Node leaves an upgraded socket with no error handler. A connection cut before the
    // WebSocket takes over (or while it is being refused) would otherwise end the process.
    socket.on("error", () => socket.destroy());
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    if (upgrade && pathname === "/api/ws") upgrade(req, socket, head);
    else socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
  });

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      throw new HttpError(400, "bad_request", "malformed address");
    }
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "same-origin");

    if (url.pathname === "/api/health") {
      const database = (await isDatabaseReachable(db)) ? "ok" : "unavailable";
      const ok = database === "ok";
      sendJson(res, ok ? 200 : 503, { status: ok ? "ok" : "degraded", database });
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      if (api && (await api(req, res, url))) return;
      sendJson(res, 404, { error: "not_found" });
      return;
    }

    if (staticDir && (req.method === "GET" || req.method === "HEAD")) {
      await serveStatic(staticDir, url.pathname, res);
      return;
    }

    sendJson(res, 404, { error: "not_found" });
  }

  return server;
}

/** Serves a file from the web build; unknown paths get index.html (client-side routing). */
async function serveStatic(root: string, pathname: string, res: http.ServerResponse) {
  const base = path.resolve(root);
  let file: string;
  try {
    file = path.resolve(base, "." + decodeURIComponent(pathname));
  } catch {
    sendJson(res, 400, { error: "bad_request" });
    return;
  }
  if (file !== base && !file.startsWith(base + path.sep)) {
    sendJson(res, 404, { error: "not_found" });
    return;
  }
  const info = await stat(file).catch(() => undefined);
  const isIndex = !info?.isFile();
  if (isIndex) file = path.join(base, "index.html");

  const type = CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream";
  res.writeHead(200, {
    "content-type": type,
    // Hashed build assets never change; the page itself must always be fresh.
    "cache-control": isIndex || file.endsWith("index.html") ? "no-cache" : "public, max-age=31536000, immutable",
    ...(type.startsWith("text/html")
      ? {
          "content-security-policy":
            "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
        }
      : {}),
  });
  createReadStream(file).on("error", () => res.destroy()).pipe(res);
}
