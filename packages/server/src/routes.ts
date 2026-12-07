import {
  canComment,
  canEdit,
  createEmptyDoc,
  isRole,
  schema,
  suggestSteps,
  toMarkdown,
  type Role,
} from "@entrelinha/schema";
import { createReadStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import type http from "node:http";
import path from "node:path";
import { Fragment, Slice, type Node as PMNode } from "prosemirror-model";
import { RemoveMarkStep, ReplaceStep, Transform, type Step } from "prosemirror-transform";
import { authenticate, hashToken, newToken, type OidcLogin, type User } from "./auth.js";
import type { Authority, SubmitResult } from "./authority.js";
import { transaction, type Pool } from "./db.js";
import type { Hub } from "./hub.js";
import {
  badRequest,
  conflict,
  field,
  forbidden,
  HttpError,
  isUuid,
  notFound,
  readBody,
  readJson,
  sendJson,
  unauthorized,
} from "./http.js";

export interface RouteDeps {
  pool: Pool;
  authority: Authority;
  hub: Hub;
  login: OidcLogin;
  assetsDir: string;
}

interface Ctx {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  params: string[];
  /** The logged-in user; throws 401 if there is none. */
  user(): Promise<User>;
}

type Handler = (ctx: Ctx) => Promise<void>;

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const MAX_IMAGE = 10 * 1024 * 1024;
const REVIEW_MARKS = new Set(["comment", "insertion", "deletion"]);

export function createRouter(deps: RouteDeps) {
  const { pool, authority, hub, login } = deps;
  const routes: Array<{ method: string; pattern: RegExp; handler: Handler }> = [];
  const route = (method: string, pattern: string, handler: Handler) =>
    routes.push({ method, pattern: new RegExp(`^${pattern.replace(/:id/g, "([^/]+)")}$`), handler });

  async function requireRole(documentId: string, user: User, allowed: (role: Role) => boolean): Promise<Role> {
    if (!isUuid(documentId)) throw notFound();
    const { rows } = await pool.query<{ role: string }>(
      "SELECT role FROM document_members WHERE document_id = $1 AND user_id = $2",
      [documentId, user.id],
    );
    const role = rows[0]?.role;
    if (!isRole(role)) throw notFound();
    if (!allowed(role)) throw forbidden(`a ${role} cannot do this`);
    return role;
  }
  const anyRole = () => true;

  function checkSubmit(result: SubmitResult): number {
    if (result.ok) return result.version;
    if (result.reason === "forbidden") throw forbidden(result.message);
    if (result.reason === "invalid") throw badRequest(result.message);
    throw conflict("document changed; try again");
  }

  // --- auth -------------------------------------------------------------------------------

  route("GET", "/api/auth/login", async ({ res, url }) => {
    await login.start(res, url.searchParams.get("return_to") ?? "/");
  });

  route("GET", "/api/auth/callback", async ({ req, res }) => {
    await login.finish(req, res);
  });

  route("POST", "/api/auth/logout", async ({ req, res }) => {
    await login.logout(req, res);
  });

  route("GET", "/api/me", async ({ res, user }) => {
    const me = await user();
    sendJson(res, 200, { id: me.id, kind: me.kind, display_name: me.displayName, email: me.email });
  });

  route("GET", "/api/users", async ({ res, url, user }) => {
    await user();
    const ids = (url.searchParams.get("ids") ?? "").split(",").filter(isUuid).slice(0, 200);
    const { rows } = await pool.query("SELECT id, kind, display_name FROM users WHERE id = ANY($1::uuid[])", [ids]);
    sendJson(res, 200, rows);
  });

  // --- documents ---------------------------------------------------------------------------

  route("GET", "/api/documents", async ({ res, user }) => {
    const me = await user();
    const { rows } = await pool.query(
      `SELECT d.id, d.title, d.updated_at, m.role
         FROM documents d JOIN document_members m ON m.document_id = d.id
        WHERE m.user_id = $1
        ORDER BY d.updated_at DESC`,
      [me.id],
    );
    sendJson(res, 200, rows);
  });

  route("POST", "/api/documents", async ({ req, res, user }) => {
    const me = await user();
    if (me.kind !== "person") throw forbidden("agents cannot create documents");
    const body = await readJson(req);
    const title = field.optionalString(body, "title") ?? "";
    const doc = createEmptyDoc(title.slice(0, 500));
    const id = await transaction(pool, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        "INSERT INTO documents (title, created_by) VALUES ($1, $2) RETURNING id",
        [title, me.id],
      );
      const documentId = rows[0]!.id;
      await client.query("INSERT INTO document_members (document_id, user_id, role) VALUES ($1, $2, 'owner')", [
        documentId,
        me.id,
      ]);
      await client.query("INSERT INTO snapshots (document_id, version, doc) VALUES ($1, 0, $2)", [
        documentId,
        JSON.stringify(doc.toJSON()),
      ]);
      return documentId;
    });
    sendJson(res, 201, { id });
  });

  route("GET", "/api/documents/:id", async ({ res, params, user }) => {
    const me = await user();
    const documentId = params[0]!;
    const role = await requireRole(documentId, me, anyRole);
    const { rows: docs } = await pool.query("SELECT id, title, created_at, updated_at FROM documents WHERE id = $1", [
      documentId,
    ]);
    const { rows: members } = await pool.query(
      `SELECT u.id, u.kind, u.display_name, u.email, m.role
         FROM document_members m JOIN users u ON u.id = m.user_id
        WHERE m.document_id = $1
        ORDER BY u.kind, u.display_name`,
      [documentId],
    );
    sendJson(res, 200, { ...docs[0], role, members });
  });

  route("DELETE", "/api/documents/:id", async ({ res, params, user }) => {
    const documentId = params[0]!;
    await requireRole(documentId, await user(), (r) => r === "owner");
    await pool.query("DELETE FROM documents WHERE id = $1", [documentId]);
    authority.evict(documentId);
    res.writeHead(204).end();
  });

  route("GET", "/api/documents/:id/export\\.md", async ({ res, params, user }) => {
    const documentId = params[0]!;
    await requireRole(documentId, await user(), anyRole);
    const { doc } = await authority.current(documentId);
    res.writeHead(200, {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": `attachment; filename="${fileName(doc)}.md"`,
    });
    res.end(toMarkdown(doc) + "\n");
  });

  // --- members -----------------------------------------------------------------------------

  route("PUT", "/api/documents/:id/members", async ({ req, res, params, user }) => {
    const me = await user();
    const documentId = params[0]!;
    await requireRole(documentId, me, (r) => r === "owner");
    const body = await readJson(req);
    const role = body.role;
    if (!isRole(role)) throw badRequest("role must be owner, editor, commenter or viewer");

    let target: string | undefined;
    if (isUuid(body.user_id)) {
      target = body.user_id;
    } else {
      const email = field.string(body, "email", { max: 320 });
      const { rows } = await pool.query<{ id: string }>(
        // The same email can belong to several accounts (one per identity provider, or after the
        // provider's address changed): pick the one that logged in most recently.
        `SELECT id FROM users u
         WHERE lower(email) = lower($1) AND kind = 'person'
         ORDER BY (SELECT max(s.expires_at) FROM sessions s WHERE s.user_id = u.id) DESC NULLS LAST, u.created_at DESC
         LIMIT 1`,
        [email],
      );
      if (!rows[0]) throw new HttpError(404, "unknown_user", "no one with that email has logged in yet");
      target = rows[0].id;
    }
    // Agents can be added only by the person who created them.
    const { rows: users } = await pool.query<{ kind: string; created_by: string | null }>(
      "SELECT kind, created_by FROM users WHERE id = $1",
      [target],
    );
    const added = users[0];
    if (!added) throw new HttpError(404, "unknown_user", "no such user");
    if (added.kind === "agent" && added.created_by !== me.id) throw forbidden("you can only add agents you created");
    if (added.kind === "agent" && role === "owner") throw badRequest("an agent cannot own a document");
    if (target === me.id && role !== "owner") throw badRequest("transfer ownership before stepping down");

    await pool.query(
      `INSERT INTO document_members (document_id, user_id, role) VALUES ($1, $2, $3)
       ON CONFLICT (document_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [documentId, target, role],
    );
    sendJson(res, 200, { user_id: target, role });
  });

  route("DELETE", "/api/documents/:id/members/:id", async ({ res, params, user }) => {
    const me = await user();
    const [documentId, userId] = params as [string, string];
    await requireRole(documentId, me, (r) => r === "owner");
    if (userId === me.id) throw badRequest("an owner cannot remove themselves");
    await pool.query("DELETE FROM document_members WHERE document_id = $1 AND user_id = $2", [documentId, userId]);
    res.writeHead(204).end();
  });

  // --- comments ----------------------------------------------------------------------------

  route("GET", "/api/documents/:id/threads", async ({ res, params, user }) => {
    const documentId = params[0]!;
    await requireRole(documentId, await user(), anyRole);
    const { rows } = await pool.query(
      `SELECT t.id, t.created_by, t.created_at, t.resolved_at, t.resolved_by,
              coalesce(json_agg(json_build_object(
                'id', c.id, 'user_id', c.user_id, 'body', c.body, 'created_at', c.created_at
              ) ORDER BY c.created_at) FILTER (WHERE c.id IS NOT NULL), '[]') AS comments
         FROM comment_threads t LEFT JOIN comments c ON c.thread_id = t.id
        WHERE t.document_id = $1
        GROUP BY t.id
        ORDER BY t.created_at`,
      [documentId],
    );
    sendJson(res, 200, rows);
  });

  /**
   * Opens a thread. The client chooses the id, creates the thread here, then adds the
   * comment mark with that id through the normal step channel.
   */
  route("POST", "/api/documents/:id/threads", async ({ req, res, params, user }) => {
    const me = await user();
    const documentId = params[0]!;
    await requireRole(documentId, me, canComment);
    const body = await readJson(req);
    const threadId = body.id;
    if (!isUuid(threadId)) throw badRequest("id must be a UUID");
    const text = field.string(body, "body");
    await transaction(pool, async (client) => {
      const { rowCount } = await client.query(
        "INSERT INTO comment_threads (id, document_id, created_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        [threadId, documentId, me.id],
      );
      if (rowCount === 0) throw conflict("thread already exists");
      await client.query("INSERT INTO comments (thread_id, user_id, body) VALUES ($1, $2, $3)", [threadId, me.id, text]);
    });
    await hub.threadsChanged(documentId);
    sendJson(res, 201, { id: threadId });
  });

  async function threadDocument(threadId: string): Promise<string> {
    if (!isUuid(threadId)) throw notFound();
    const { rows } = await pool.query<{ document_id: string }>("SELECT document_id FROM comment_threads WHERE id = $1", [
      threadId,
    ]);
    if (!rows[0]) throw notFound();
    return rows[0].document_id;
  }

  route("POST", "/api/threads/:id/comments", async ({ req, res, params, user }) => {
    const me = await user();
    const threadId = params[0]!;
    const documentId = await threadDocument(threadId);
    await requireRole(documentId, me, canComment);
    const text = field.string(await readJson(req), "body");
    const { rows } = await pool.query<{ id: string }>(
      "INSERT INTO comments (thread_id, user_id, body) VALUES ($1, $2, $3) RETURNING id",
      [threadId, me.id, text],
    );
    await hub.threadsChanged(documentId);
    sendJson(res, 201, { id: rows[0]!.id });
  });

  /** Resolving removes the thread's mark from the text; the conversation stays in history. */
  route("POST", "/api/threads/:id/resolve", async ({ res, params, user }) => {
    const me = await user();
    const threadId = params[0]!;
    const documentId = await threadDocument(threadId);
    const role = await requireRole(documentId, me, canComment);
    const mark = schema.marks.comment.create({ thread_id: threadId });
    checkSubmit(
      await authority.submitServer(documentId, { id: me.id, role }, (doc) => {
        const tr = new Transform(doc).removeMark(0, doc.content.size, mark);
        return tr.steps.filter((s) => s instanceof RemoveMarkStep);
      }),
    );
    await pool.query("UPDATE comment_threads SET resolved_at = now(), resolved_by = $2 WHERE id = $1 AND resolved_at IS NULL", [
      threadId,
      me.id,
    ]);
    await hub.threadsChanged(documentId);
    res.writeHead(204).end();
  });

  // --- suggestions from AI agents ----------------------------------------------------------

  /**
   * An agent proposes edits as find/replace pairs. Each becomes a suggestion authored by the
   * agent; nothing is changed directly.
   *   { "edits": [{ "find": "teh", "replace": "the" }, { "find": "an old sentence.", "replace": "" }] }
   */
  route("POST", "/api/documents/:id/suggestions", async ({ req, res, params, user }) => {
    const me = await user();
    const documentId = params[0]!;
    const role = await requireRole(documentId, me, canComment);
    const body = await readJson(req);
    const edits = body.edits;
    if (!Array.isArray(edits) || edits.length === 0 || edits.length > 100) throw badRequest("edits must be a list of 1-100 edits");
    const parsed = edits.map((e: unknown, i) => {
      const edit = (e ?? {}) as Record<string, unknown>;
      if (typeof edit.find !== "string" || edit.find.length === 0 || typeof edit.replace !== "string") {
        throw badRequest(`edits[${i}] needs find (non-empty) and replace strings`);
      }
      return { find: edit.find, replace: edit.replace };
    });

    const missing: string[] = [];
    const suggestionIds: string[] = [];
    const version = checkSubmit(
      // Suggestion marks are signed by the agent; the role check then only needs "may change
      // the document", which commenters may not do directly, hence editor rights here.
      await authority.submitServer(documentId, { id: me.id, role: role === "commenter" ? "editor" : role }, (doc) => {
        const out = new Transform(doc);
        for (const edit of parsed) {
          const range = findText(out.doc, edit.find);
          if (!range) {
            missing.push(edit.find);
            continue;
          }
          // Suggest only what changes: "words here" → "phrases here" marks "words" and "phrases".
          const { prefix, suffix } = commonEnds(edit.find, edit.replace);
          const from = range.from + prefix;
          const to = range.to - suffix;
          const replacement = edit.replace.slice(prefix, edit.replace.length - suffix);
          if (from === to && !replacement) continue;
          const direct = new Transform(out.doc);
          const marks = out.doc.resolve(from).marks().filter((m) => !REVIEW_MARKS.has(m.type.name));
          if (replacement) direct.replaceWith(from, to, schema.text(replacement, marks));
          else direct.delete(from, to);
          const id = crypto.randomUUID();
          const suggested = suggestSteps(out.doc, direct.steps, { authorId: me.id, newId: () => id });
          if (!suggested) {
            missing.push(edit.find);
            continue;
          }
          for (const step of suggested.transform.steps) out.step(step);
          suggestionIds.push(id);
        }
        return out.steps as Step[];
      }),
    );
    sendJson(res, missing.length ? 207 : 201, { version, suggestion_ids: suggestionIds, not_found: missing });
  });

  route("GET", "/api/agents", async ({ res, user }) => {
    const me = await user();
    const { rows } = await pool.query(
      "SELECT id, display_name, created_at FROM users WHERE kind = 'agent' AND created_by = $1 ORDER BY created_at",
      [me.id],
    );
    sendJson(res, 200, rows);
  });

  /** Creates an agent identity. Its token is shown once; only a hash is kept. */
  route("POST", "/api/agents", async ({ req, res, user }) => {
    const me = await user();
    if (me.kind !== "person") throw forbidden("only people create agents");
    const name = field.string(await readJson(req), "name", { max: 100 });
    const token = newToken();
    const { rows } = await pool.query<{ id: string }>(
      "INSERT INTO users (kind, display_name, token_hash, created_by) VALUES ('agent', $1, $2, $3) RETURNING id",
      [name, hashToken(token), me.id],
    );
    sendJson(res, 201, { id: rows[0]!.id, display_name: name, token });
  });

  // --- versions ----------------------------------------------------------------------------

  route("GET", "/api/documents/:id/versions", async ({ res, params, user }) => {
    const documentId = params[0]!;
    await requireRole(documentId, await user(), anyRole);
    const { version } = await authority.current(documentId);
    const { rows } = await pool.query(
      `SELECT version, name, created_by, created_at FROM named_versions
        WHERE document_id = $1 ORDER BY version DESC`,
      [documentId],
    );
    sendJson(res, 200, { current: version, named: rows });
  });

  route("POST", "/api/documents/:id/versions", async ({ req, res, params, user }) => {
    const me = await user();
    const documentId = params[0]!;
    await requireRole(documentId, me, canComment);
    const body = await readJson(req);
    const name = field.string(body, "name", { max: 200 });
    const { version: current } = await authority.current(documentId);
    const version = body.version === undefined ? current : field.int(body, "version");
    if (version > current) throw badRequest("that version does not exist yet");
    await pool.query(
      `INSERT INTO named_versions (document_id, version, name, created_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (document_id, version) DO UPDATE SET name = EXCLUDED.name`,
      [documentId, version, name, me.id],
    );
    sendJson(res, 201, { version, name });
  });

  /**
   * Everything needed to compare two versions: both documents and the steps between them,
   * each with its author, so the client can show who changed what.
   */
  route("GET", "/api/documents/:id/compare", async ({ res, params, url, user }) => {
    const documentId = params[0]!;
    await requireRole(documentId, await user(), anyRole);
    const { version: current } = await authority.current(documentId);
    const from = Number(url.searchParams.get("from"));
    const to = Number(url.searchParams.get("to") ?? current);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > current || from > to) {
      throw badRequest(`from and to must be versions with 0 <= from <= to <= ${current}`);
    }
    if (to - from > 20_000) throw badRequest("compare at most 20000 versions at once");
    const before = await authority.docAt(documentId, from);
    const { rows } = await pool.query(
      `SELECT version, step, user_id, created_at FROM steps
        WHERE document_id = $1 AND version > $2 AND version <= $3 ORDER BY version`,
      [documentId, from, to],
    );
    sendJson(res, 200, { from, to, doc: before.toJSON(), steps: rows });
  });

  /** Restoring writes new steps that bring the document back; history is never cut. */
  route("POST", "/api/documents/:id/restore", async ({ req, res, params, user }) => {
    const me = await user();
    const documentId = params[0]!;
    const role = await requireRole(documentId, me, canEdit);
    const target = field.int(await readJson(req), "version");
    const { version: current } = await authority.current(documentId);
    if (target > current) throw badRequest("that version does not exist");
    const old = await authority.docAt(documentId, target);
    const version = checkSubmit(
      await authority.submitServer(documentId, { id: me.id, role }, (doc) =>
        doc.content.eq(old.content) ? null : [new ReplaceStep(0, doc.content.size, new Slice(Fragment.from(old.content), 0, 0))],
      ),
    );
    sendJson(res, 200, { version });
  });

  // --- assets ------------------------------------------------------------------------------

  route("POST", "/api/assets", async ({ req, res, user }) => {
    const me = await user();
    const type = (req.headers["content-type"] ?? "").split(";")[0]!.trim();
    if (!IMAGE_TYPES.has(type)) throw new HttpError(415, "unsupported_media_type", "upload PNG, JPEG, GIF or WebP");
    const data = await readBody(req, MAX_IMAGE);
    if (data.length === 0) throw badRequest("empty upload");
    const { rows } = await pool.query<{ id: string }>(
      "INSERT INTO assets (content_type, size, created_by) VALUES ($1, $2, $3) RETURNING id",
      [type, data.length, me.id],
    );
    const id = rows[0]!.id;
    await mkdir(deps.assetsDir, { recursive: true });
    await writeFile(path.join(deps.assetsDir, id), data);
    sendJson(res, 201, { id });
  });

  route("GET", "/api/assets/:id", async ({ res, params, user }) => {
    await user();
    const id = params[0]!;
    if (!isUuid(id)) throw notFound();
    const { rows } = await pool.query<{ content_type: string; size: number }>(
      "SELECT content_type, size FROM assets WHERE id = $1",
      [id],
    );
    const asset = rows[0];
    if (!asset) throw notFound();
    res.writeHead(200, {
      "content-type": asset.content_type,
      "content-length": asset.size,
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    });
    createReadStream(path.join(deps.assetsDir, id))
      .on("error", () => res.destroy())
      .pipe(res);
  });

  /** Returns true if it handled the request. */
  return async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
    let cached: Promise<User | null> | undefined;
    const user = async () => {
      cached ??= authenticate(pool, req);
      const u = await cached;
      if (!u) throw unauthorized();
      return u;
    };
    let pathMatched = false;
    for (const r of routes) {
      const m = r.pattern.exec(url.pathname);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== req.method) continue;
      await r.handler({ req, res, url, params: m.slice(1).map(decodeURIComponent), user });
      return true;
    }
    if (pathMatched) throw new HttpError(405, "method_not_allowed");
    return false;
  };
}

/** Finds `needle` inside one textblock; text already suggested for deletion is skipped. */
export function findText(doc: PMNode, needle: string): { from: number; to: number } | null {
  let found: { from: number; to: number } | null = null;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (!node.isTextblock) return true;
    let text = "";
    const positions: number[] = [];
    node.forEach((child, offset) => {
      if (!child.isText || child.marks.some((m) => m.type === schema.marks.deletion)) return;
      for (let i = 0; i < child.text!.length; i++) {
        text += child.text![i];
        positions.push(pos + 1 + offset + i);
      }
    });
    const index = text.indexOf(needle);
    if (index >= 0) {
      const from = positions[index]!;
      const to = positions[index + needle.length - 1]! + 1;
      // The match must be contiguous in the document (no deleted text inside it).
      if (to - from === needle.length) found = { from, to };
    }
    return false;
  });
  return found;
}

/** Lengths of the start and end two strings share, without overlapping. */
export function commonEnds(a: string, b: string) {
  const max = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < max && a[prefix] === b[prefix]) prefix++;
  // Keep whole words together: back up to the start of the word the change is in.
  while (prefix > 0 && /\w/.test(a[prefix - 1]!) && (/\w/.test(a[prefix] ?? "") || /\w/.test(b[prefix] ?? ""))) prefix--;
  let suffix = 0;
  while (suffix < max - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  while (
    suffix > 0 &&
    /\w/.test(a[a.length - suffix]!) &&
    (/\w/.test(a[a.length - 1 - suffix] ?? "") || /\w/.test(b[b.length - 1 - suffix] ?? ""))
  )
    suffix--;
  return { prefix, suffix };
}

function fileName(doc: PMNode) {
  return (doc.firstChild?.textContent || "document").replace(/[^\w\- ]+/g, "").trim().slice(0, 80) || "document";
}
