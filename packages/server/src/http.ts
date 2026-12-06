import type http from "node:http";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

export const badRequest = (message: string) => new HttpError(400, "bad_request", message);
export const unauthorized = () => new HttpError(401, "unauthorized", "log in first");
export const forbidden = (message = "not allowed") => new HttpError(403, "forbidden", message);
export const notFound = () => new HttpError(404, "not_found");
export const conflict = (message: string) => new HttpError(409, "conflict", message);

export function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: http.OutgoingHttpHeaders = {}) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

export function redirect(res: http.ServerResponse, location: string, headers: http.OutgoingHttpHeaders = {}) {
  res.writeHead(302, { location, "cache-control": "no-store", ...headers });
  res.end();
}

export async function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, "too_large", `body over ${limit} bytes`);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req: http.IncomingMessage, limit = 1_000_000): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) {
    throw new HttpError(415, "unsupported_media_type", "send application/json");
  }
  try {
    const value: unknown = JSON.parse((await readBody(req, limit)).toString("utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw badRequest("body must be a JSON object");
  }
}

export function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    if (name && !cookies.has(name)) {
      try {
        cookies.set(name, decodeURIComponent(part.slice(i + 1).trim()));
      } catch {
        // Ignore malformed cookies.
      }
    }
  }
  return cookies;
}

export function cookie(name: string, value: string, options: { maxAge?: number; secure: boolean; path?: string }) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path ?? "/"}`, "HttpOnly", "SameSite=Lax"];
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}

/** Field readers for request bodies; each throws a 400 naming the field. */
export const field = {
  string(body: Record<string, unknown>, name: string, { min = 1, max = 10_000 } = {}): string {
    const v = body[name];
    if (typeof v !== "string" || v.trim().length < min || v.length > max) {
      throw badRequest(`${name} must be a string of ${min}-${max} characters`);
    }
    return v.trim();
  },
  optionalString(body: Record<string, unknown>, name: string): string | undefined {
    const v = body[name];
    if (v === undefined || v === null || v === "") return undefined;
    if (typeof v !== "string") throw badRequest(`${name} must be a string`);
    return v.trim();
  },
  int(body: Record<string, unknown>, name: string, min = 0): number {
    const v = body[name];
    if (typeof v !== "number" || !Number.isInteger(v) || v < min) throw badRequest(`${name} must be an integer >= ${min}`);
    return v;
  },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID.test(v);
}
