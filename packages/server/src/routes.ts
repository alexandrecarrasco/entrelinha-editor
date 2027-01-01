import {
  canComment,
  canEdit,
  documentFileName,
  findText,
  isRole,
  suggestContent,
  suggestEdits,
  toMarkdown,
  type Role,
} from "@entrelinha/schema";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import type http from "node:http";
import path from "node:path";
import { Fragment, Slice, type Node as PMNode } from "prosemirror-model";
import { AddMarkStep, RemoveMarkStep, ReplaceStep, Transform, type Step } from "prosemirror-transform";
import {
  accessSubject,
  authenticate,
  effectiveRole,
  hashToken,
  issuePersonalAgentToken,
  newToken,
  type OidcLogin,
  type User,
} from "./auth.js";
import type { Authority, SubmitResult } from "./authority.js";
import { transaction, type Client, type Pool } from "./db.js";
import type { Directory } from "./directory.js";
import type { Hub } from "./hub.js";
import { createMcp, stringArg, type McpTool } from "./mcp.js";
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
  /** Where people open entrelinha: changes asked for by a page on any other site are refused. */
  publicUrl?: string;
  /** How many bytes of images one person may keep; 0 or unset for no limit. */
  uploadQuotaBytes?: number;
  /** The organisation's directory, when there is one to pick people from. */
  directory?: Directory | undefined;
  /** How long a login lasts; a personal agent's token lasts as long after its person's last login. */
  sessionDays?: number;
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

export function createRouter(deps: RouteDeps) {
  const { pool, authority, hub, login } = deps;
  const { kit } = authority;
  const allowedOrigin = deps.publicUrl ? new URL(deps.publicUrl).origin : undefined;
  const routes: Array<{ method: string; pattern: RegExp; handler: Handler }> = [];
  const route = (method: string, pattern: string, handler: Handler) =>
    routes.push({ method, pattern: new RegExp(`^${pattern.replace(/:id/g, "([^/]+)")}$`), handler });

  async function requireRole(documentId: string, user: User, allowed: (role: Role) => boolean): Promise<Role> {
    if (!isUuid(documentId)) throw notFound();
    // A personal agent goes where its person goes, as a commenter at most.
    const { rows } = await pool.query<{ role: string }>(
      "SELECT role FROM document_members WHERE document_id = $1 AND user_id = $2",
      [documentId, accessSubject(user)],
    );
    if (!isRole(rows[0]?.role)) throw notFound();
    const role = effectiveRole(user, rows[0].role);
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
    const userId = await login.logout(req, res);
    if (userId) await hub.accessChanged(userId);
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

  /**
   * People to share with whose name or address matches `q`: those who have logged in
   * (`user_id`), then, where there is a directory, those who have not yet (`directory_id`).
   * `directory` says whether the directory answered.
   */
  route("GET", "/api/people", async ({ res, url, user }) => {
    const me = await user();
    if (me.kind !== "person") throw forbidden("only people look people up");
    const q = (url.searchParams.get("q") ?? "").trim();
    if (q.length < 2 || q.length > 100) return sendJson(res, 200, { people: [], directory: Boolean(deps.directory) });

    type Account = { id: string; display_name: string; email: string | null };
    const toEntry = (a: Account) => ({ user_id: a.id, name: a.display_name, email: a.email });
    const issuer = login.issuer ?? null;
    const { rows: accounts } = await pool.query<Account>(
      `SELECT id, display_name, email FROM users
        WHERE kind = 'person' AND rtrim(oidc_issuer, '/') = $1 AND id <> $3
          AND (display_name ILIKE $2 OR email ILIKE $2)
        ORDER BY display_name LIMIT 8`,
      [issuer, `%${q.replace(/[\\%_]/g, "\\$&")}%`, me.id],
    );
    const people: Array<{ user_id?: string; directory_id?: string; name: string; email: string | null }> = accounts.map(toEntry);

    let directory = false;
    if (deps.directory) {
      try {
        const found = await deps.directory.search(q, 8);
        directory = true;
        // Someone in the directory who has logged in is listed once, as their account.
        const emails = found.flatMap((p) => (p.email ? [p.email.toLowerCase()] : []));
        const { rows: known } = await pool.query<Account>(
          "SELECT id, display_name, email FROM users WHERE kind = 'person' AND rtrim(oidc_issuer, '/') = $1 AND lower(email) = ANY($2::text[])",
          [issuer, emails],
        );
        const byEmail = new Map(known.map((a) => [a.email!.toLowerCase(), a]));
        for (const p of found) {
          const account = p.email ? byEmail.get(p.email.toLowerCase()) : undefined;
          if (account) {
            if (account.id !== me.id && !people.some((e) => e.user_id === account.id)) people.push(toEntry(account));
          } else if (p.email) {
            people.push({ directory_id: p.id, name: p.name, email: p.email });
          }
        }
      } catch (error) {
        console.error("directory search failed:", error);
      }
    }
    sendJson(res, 200, { people: people.slice(0, 12), directory });
  });

  // --- documents ---------------------------------------------------------------------------

  async function listDocuments(me: User) {
    const { rows } = await pool.query<{ id: string; title: string; updated_at: string; role: Role }>(
      `SELECT d.id, d.title, d.updated_at, m.role
         FROM documents d JOIN document_members m ON m.document_id = d.id
        WHERE m.user_id = $1
        ORDER BY d.updated_at DESC`,
      [accessSubject(me)],
    );
    return rows.map((row) => ({ ...row, role: effectiveRole(me, row.role) }));
  }

  route("GET", "/api/documents", async ({ res, user }) => {
    sendJson(res, 200, await listDocuments(await user()));
  });

  route("POST", "/api/documents", async ({ req, res, user }) => {
    const me = await user();
    if (me.kind !== "person") throw forbidden("agents cannot create documents");
    const body = await readJson(req);
    const title = field.optionalString(body, "title") ?? "";
    const doc = kit.createEmptyDoc(title.slice(0, 500));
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
    // Shares waiting for their person's first login: the owner's business only.
    const { rows: pending } =
      role === "owner"
        ? await pool.query(
            "SELECT email, display_name, role FROM pending_members WHERE document_id = $1 ORDER BY created_at",
            [documentId],
          )
        : { rows: [] };
    sendJson(res, 200, { ...docs[0], role, members, pending });
  });

  route("DELETE", "/api/documents/:id", async ({ res, params, user }) => {
    const documentId = params[0]!;
    await requireRole(documentId, await user(), (r) => r === "owner");
    const images = await imagesIn(documentId);
    await pool.query("DELETE FROM documents WHERE id = $1", [documentId]);
    authority.evict(documentId);
    // Whoever has it open, on any instance, is told it is gone.
    await hub.membersChanged(documentId);
    res.writeHead(204).end();
    // After answering: looking through every other document can take a while.
    removeUnusedAssets(images).catch((error: unknown) => console.error("removing unused images failed:", error));
  });

  /** The uploaded images a document uses or has used, at any version. */
  async function imagesIn(documentId: string): Promise<string[]> {
    const { rows } = await pool.query<{ id: string | null }>(
      `SELECT DISTINCT image #>> '{}' AS id
         FROM (SELECT step AS j FROM steps WHERE document_id = $1
               UNION ALL SELECT doc FROM snapshots WHERE document_id = $1) AS source,
              LATERAL jsonb_path_query(source.j, 'lax $.** ? (@.type == "image").attrs.asset_id') AS image`,
      [documentId],
    );
    return rows.map((r) => r.id).filter(isUuid);
  }

  /** Deletes the images no document mentions any more, at any version: the file and its row. */
  async function removeUnusedAssets(ids: string[]): Promise<void> {
    for (const id of ids) {
      // Ids are UUIDs made here, so matching the text of the stored JSON is exact enough.
      const { rowCount } = await pool.query(
        `DELETE FROM assets WHERE id = $1
            AND NOT EXISTS (SELECT 1 FROM steps WHERE step::text LIKE $2)
            AND NOT EXISTS (SELECT 1 FROM snapshots WHERE doc::text LIKE $2)`,
        [id, `%${id}%`],
      );
      if (rowCount) await rm(path.join(deps.assetsDir, id), { force: true });
    }
  }

  route("GET", "/api/documents/:id/export\\.md", async ({ res, params, user }) => {
    const documentId = params[0]!;
    await requireRole(documentId, await user(), anyRole);
    const { doc } = await authority.current(documentId);
    const name = documentFileName(doc);
    // Headers are ASCII: the name without accents for old clients, then the real one.
    const plain = name.normalize("NFD").replace(/[^\w\- ]+/g, "").trim() || "document";
    res.writeHead(200, {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": `attachment; filename="${plain}.md"; filename*=UTF-8''${encodeURIComponent(name)}.md`,
    });
    res.end(toMarkdown(doc) + "\n");
  });

  // --- members -----------------------------------------------------------------------------

  /**
   * A document always keeps an owner. The lock makes owners who change each other's roles,
   * or step down, at the same moment go one after the other, and whoever comes second must
   * still be an owner. Returns the owners' ids.
   */
  async function lockOwners(client: Client, documentId: string, me: User): Promise<string[]> {
    const { rows } = await client.query<{ user_id: string }>(
      "SELECT user_id FROM document_members WHERE document_id = $1 AND role = 'owner' ORDER BY user_id FOR UPDATE",
      [documentId],
    );
    const owners = rows.map((r) => r.user_id);
    if (!owners.includes(me.id)) throw forbidden("you no longer own this document");
    return owners;
  }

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
      // By address: typed, or that of someone picked from the directory (asked for again
      // here, so the address is the directory's and not the browser's word for it).
      let email: string;
      let picked: { id: string; name: string } | undefined;
      if (body.directory_id !== undefined) {
        if (!deps.directory || !isUuid(body.directory_id)) throw badRequest("there is no directory to pick from");
        const person = await deps.directory.get(body.directory_id).catch((error: unknown) => {
          console.error("directory lookup failed:", error);
          throw new HttpError(503, "directory_unavailable", "the directory cannot be reached right now");
        });
        if (!person) throw new HttpError(404, "unknown_user", "no such person in the directory");
        if (!person.email) throw badRequest("that account has no address to share with");
        email = person.email;
        picked = person;
      } else {
        email = field.string(body, "email", { max: 320 });
      }
      // Only accounts of the current provider, whose emails it verified. Accounts left over from
      // another provider (or from an old provider address) are not found by email.
      const { rows } = await pool.query<{ id: string }>(
        "SELECT id FROM users WHERE lower(email) = lower($1) AND kind = 'person' AND rtrim(oidc_issuer, '/') = $2 LIMIT 2",
        [email, login.issuer ?? null],
      );
      if (rows[1]) throw new HttpError(409, "ambiguous_email", "more than one account has that email");
      if (!rows[0]) {
        // Nobody with that address has logged in yet: the share waits for their first login.
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw badRequest("that is not an email address");
        if (role === "owner") throw badRequest("someone who has not logged in yet cannot own a document");
        if (!login.issuer) throw new HttpError(503, "login_unavailable", "no identity provider configured");
        await pool.query(
          `INSERT INTO pending_members (document_id, email, oidc_issuer, directory_id, display_name, role, invited_by)
           VALUES ($1, lower($2), $3, $4, $5, $6, $7)
           ON CONFLICT (document_id, email) DO UPDATE
             SET role = EXCLUDED.role, directory_id = EXCLUDED.directory_id, display_name = EXCLUDED.display_name`,
          [documentId, email, login.issuer, picked?.id ?? null, picked?.name ?? null, role, me.id],
        );
        return sendJson(res, 202, { pending: true, email: email.toLowerCase(), role });
      }
      target = rows[0].id;
    }
    // Agents can be added only by the person who created them.
    const { rows: users } = await pool.query<{ kind: string; created_by: string | null; personal_of: string | null }>(
      "SELECT kind, created_by, personal_of FROM users WHERE id = $1 AND revoked_at IS NULL",
      [target],
    );
    const added = users[0];
    if (!added) throw new HttpError(404, "unknown_user", "no such user");
    if (added.kind === "agent" && added.created_by !== me.id) throw forbidden("you can only add agents you created");
    if (added.personal_of) throw badRequest("a personal agent is not added to documents: it goes where its person goes");
    if (added.kind === "agent" && role === "owner") throw badRequest("an agent cannot own a document");

    await transaction(pool, async (client) => {
      const owners = await lockOwners(client, documentId, me);
      if (target === me.id && role !== "owner" && owners.length === 1) {
        throw badRequest("make someone else an owner before stepping down");
      }
      await client.query(
        `INSERT INTO document_members (document_id, user_id, role) VALUES ($1, $2, $3)
         ON CONFLICT (document_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
        [documentId, target, role],
      );
    });
    await hub.membersChanged(documentId);
    sendJson(res, 200, { user_id: target, role });
  });

  /** Takes back a share that is still waiting for its person's first login. */
  route("DELETE", "/api/documents/:id/pending", async ({ res, params, url, user }) => {
    const documentId = params[0]!;
    await requireRole(documentId, await user(), (r) => r === "owner");
    const email = (url.searchParams.get("email") ?? "").toLowerCase();
    await pool.query("DELETE FROM pending_members WHERE document_id = $1 AND email = $2", [documentId, email]);
    res.writeHead(204).end();
  });

  route("DELETE", "/api/documents/:id/members/:id", async ({ res, params, user }) => {
    const me = await user();
    const [documentId, userId] = params as [string, string];
    await requireRole(documentId, me, (r) => r === "owner");
    if (!isUuid(userId)) throw notFound();
    if (userId === me.id) throw badRequest("an owner cannot remove themselves");
    await transaction(pool, async (client) => {
      await lockOwners(client, documentId, me);
      await client.query("DELETE FROM document_members WHERE document_id = $1 AND user_id = $2", [documentId, userId]);
    });
    await hub.membersChanged(documentId);
    res.writeHead(204).end();
  });

  // --- comments ----------------------------------------------------------------------------

  interface ThreadRow {
    id: string;
    created_by: string;
    created_at: string;
    resolved_at: string | null;
    resolved_by: string | null;
    comments: Array<{ id: string; user_id: string; body: string; created_at: string }>;
  }

  async function threadsOf(documentId: string): Promise<ThreadRow[]> {
    const { rows } = await pool.query<ThreadRow>(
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
    return rows;
  }

  route("GET", "/api/documents/:id/threads", async ({ res, params, user }) => {
    const documentId = params[0]!;
    await requireRole(documentId, await user(), anyRole);
    sendJson(res, 200, await threadsOf(documentId));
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
    const text = field.string(await readJson(req), "body");
    sendJson(res, 201, { id: await reply(me, params[0]!, text) });
  });

  async function reply(me: User, threadId: string, text: string): Promise<string> {
    const documentId = await threadDocument(threadId);
    await requireRole(documentId, me, canComment);
    const { rows } = await pool.query<{ id: string }>(
      "INSERT INTO comments (thread_id, user_id, body) VALUES ($1, $2, $3) RETURNING id",
      [threadId, me.id, text],
    );
    await hub.threadsChanged(documentId);
    return rows[0]!.id;
  }

  /**
   * Opens a thread on the first place `quote` appears, all on the server: for callers that
   * do not hold the document open (agents). Returns the thread's id.
   */
  async function commentOn(me: User, documentId: string, quote: string, text: string): Promise<string> {
    const role = await requireRole(documentId, me, canComment);
    const threadId = randomUUID();
    await transaction(pool, async (client) => {
      await client.query("INSERT INTO comment_threads (id, document_id, created_by) VALUES ($1, $2, $3)", [threadId, documentId, me.id]);
      await client.query("INSERT INTO comments (thread_id, user_id, body) VALUES ($1, $2, $3)", [threadId, me.id, text]);
    });
    let found = false;
    const result = await authority
      .submitServer(documentId, { id: me.id, role }, (doc) => {
        const range = findText(doc, quote);
        if (!range) return null;
        found = true;
        return [new AddMarkStep(range.from, range.to, kit.schema.marks.comment!.create({ thread_id: threadId }))];
      })
      .catch((error: unknown) => ({ ok: false as const, reason: "invalid" as const, message: String(error) }));
    if (!found || !result.ok) {
      // A thread with no words to sit on would never show: take it back.
      await pool.query("DELETE FROM comment_threads WHERE id = $1", [threadId]);
      if (!found) throw badRequest("that text is not in the document; quote it exactly, from within one paragraph");
      checkSubmit(result);
    }
    await hub.threadsChanged(documentId);
    return threadId;
  }

  /** Resolving removes the thread's mark from the text; the conversation stays in history. */
  route("POST", "/api/threads/:id/resolve", async ({ res, params, user }) => {
    const me = await user();
    const threadId = params[0]!;
    const documentId = await threadDocument(threadId);
    const role = await requireRole(documentId, me, canComment);
    const mark = kit.schema.marks.comment!.create({ thread_id: threadId });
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
    const result = await suggest(me, params[0]!, (await readJson(req)).edits);
    sendJson(res, result.not_found.length ? 207 : 201, result);
  });

  async function suggest(me: User, documentId: string, edits: unknown) {
    const role = await requireRole(documentId, me, canComment);
    if (!Array.isArray(edits) || edits.length === 0 || edits.length > 100) throw badRequest("edits must be a list of 1-100 edits");
    const parsed = edits.map((e: unknown, i) => {
      const edit = (e ?? {}) as Record<string, unknown>;
      if (typeof edit.find !== "string" || edit.find.length === 0 || typeof edit.replace !== "string") {
        throw badRequest(`edits[${i}] needs find (non-empty) and replace strings`);
      }
      return { find: edit.find, replace: edit.replace, formatted: edit.formatted === true };
    });

    const missing: string[] = [];
    const suggestionIds: string[] = [];
    const version = checkSubmit(
      // Suggestion marks are signed by the agent; the role check then only needs "may change
      // the document", which commenters may not do directly, hence editor rights here.
      await authority.submitServer(documentId, { id: me.id, role: role === "commenter" ? "editor" : role }, (doc) => {
        const result = suggestEdits(doc, parsed, { authorId: me.id });
        missing.push(...result.notFound);
        suggestionIds.push(...result.suggestionIds);
        return result.transform.steps as Step[];
      }),
    );
    return { version, suggestion_ids: suggestionIds, not_found: missing };
  }

  /** New content from Markdown, as one suggestion by `me` (see suggestContent). */
  async function suggestNew(me: User, documentId: string, markdown: string, after: string | undefined) {
    const role = await requireRole(documentId, me, canComment);
    let found = true;
    let refused: string | undefined;
    const result = await authority.submitServer(documentId, { id: me.id, role: role === "commenter" ? "editor" : role }, (doc) => {
      try {
        const made = suggestContent(doc, markdown, { after }, { authorId: me.id });
        found = made.found;
        return made.found ? (made.transform.steps as Step[]) : null;
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        refused = error.message;
        return null;
      }
    });
    if (refused) throw badRequest(refused);
    if (!found) throw badRequest("the text to write after is not in the document; quote it exactly, from within one paragraph");
    checkSubmit(result);
  }

  route("GET", "/api/agents", async ({ res, user }) => {
    const me = await user();
    const { rows } = await pool.query(
      `SELECT id, display_name, created_at FROM users
        WHERE kind = 'agent' AND created_by = $1 AND revoked_at IS NULL AND personal_of IS NULL
        ORDER BY created_at`,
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

  /**
   * Revokes an agent: its token stops working at once and it leaves every document. What it
   * suggested and commented stays, under its name.
   */
  route("DELETE", "/api/agents/:id", async ({ res, params, user }) => {
    const me = await user();
    const agentId = params[0]!;
    if (!isUuid(agentId)) throw notFound();
    const { rowCount } = await pool.query(
      "UPDATE users SET revoked_at = now() WHERE id = $1 AND kind = 'agent' AND created_by = $2 AND revoked_at IS NULL AND personal_of IS NULL",
      [agentId, me.id],
    );
    if (!rowCount) throw notFound();
    const { rows } = await pool.query<{ document_id: string }>(
      "DELETE FROM document_members WHERE user_id = $1 RETURNING document_id",
      [agentId],
    );
    for (const row of rows) await hub.membersChanged(row.document_id);
    res.writeHead(204).end();
  });

  // --- personal agents and the MCP server ----------------------------------------------------

  /** Whether the person has an agent of their own that an assistant can connect as. */
  route("GET", "/api/personal-agent", async ({ res, user }) => {
    const me = await user();
    const { rows } = await pool.query<{ display_name: string; token_expires_at: string }>(
      "SELECT display_name, token_expires_at FROM users WHERE personal_of = $1 AND revoked_at IS NULL AND token_expires_at > now()",
      [me.id],
    );
    sendJson(res, 200, {
      active: Boolean(rows[0]),
      name: rows[0]?.display_name ?? null,
      expires_at: rows[0]?.token_expires_at ?? null,
      mcp_url: deps.publicUrl ? `${deps.publicUrl}/api/mcp` : null,
    });
  });

  /** An earlier token of this person's agent has ended: so do the connections made with it. */
  async function personalAgentChanged(person: User) {
    const { rows } = await pool.query<{ id: string }>("SELECT id FROM users WHERE personal_of = $1", [person.id]);
    if (rows[0]) await hub.accessChanged(rows[0].id);
  }

  /** Makes the person's agent (or renews it) and shows its token, once. Any earlier token stops working. */
  route("POST", "/api/personal-agent/token", async ({ res, user }) => {
    const me = await user();
    if (me.kind !== "person") throw forbidden("only people have a personal agent");
    const token = await issuePersonalAgentToken(pool, me, deps.sessionDays ?? 30);
    await personalAgentChanged(me);
    sendJson(res, 201, { token });
  });

  /** Turns the person's agent off: its token stops working. What it wrote stays. */
  route("DELETE", "/api/personal-agent", async ({ res, user }) => {
    const me = await user();
    await pool.query("UPDATE users SET revoked_at = now() WHERE personal_of = $1 AND revoked_at IS NULL", [me.id]);
    await personalAgentChanged(me);
    res.writeHead(204).end();
  });

  const documentIdSchema = { type: "string", description: "The document's id, as list_documents gives it." };
  const tools: McpTool[] = [
    {
      name: "list_documents",
      title: "List documents",
      description: "The documents you can open, most recently changed first, with your role on each.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      readOnly: true,
      run: async (me) =>
        (await listDocuments(me)).map((d) => ({
          document_id: d.id,
          title: d.title || "Untitled",
          role: d.role,
          updated_at: d.updated_at,
          ...(deps.publicUrl ? { url: `${deps.publicUrl}/d/${d.id}` } : {}),
        })),
    },
    {
      name: "read_document",
      title: "Read a document",
      description:
        "A document's text as Markdown. Suggestions still waiting for a decision are in CriticMarkup: {++added++} and {--deleted--}. The first heading is the title.",
      inputSchema: { type: "object", properties: { document_id: documentIdSchema }, required: ["document_id"], additionalProperties: false },
      readOnly: true,
      async run(me, args) {
        const documentId = stringArg(args, "document_id", 36);
        await requireRole(documentId, me, anyRole);
        return toMarkdown((await authority.current(documentId)).doc);
      },
    },
    {
      name: "suggest_edits",
      title: "Suggest edits",
      description:
        "Proposes changes to a document as suggestions under your name; people accept or reject each one. " +
        "Each edit replaces the first place `find` appears. `find` must be the document's text exactly as it reads, " +
        "without Markdown marks, from within one paragraph; quote enough words around the change for it to be the only match. " +
        "An empty `replace` suggests deleting the text. To change formatting (bold, italic, code, a link), set `formatted` and " +
        "write `replace` as Markdown. For new paragraphs, headings, lists or tables use suggest_content. " +
        "Returns the texts that were not found, if any.",
      inputSchema: {
        type: "object",
        properties: {
          document_id: documentIdSchema,
          edits: {
            type: "array",
            minItems: 1,
            maxItems: 100,
            items: {
              type: "object",
              properties: {
                find: { type: "string", description: "Text to find, exactly as in the document." },
                replace: { type: "string", description: "What to put instead; empty to delete." },
                formatted: {
                  type: "boolean",
                  description: "True when `replace` is inline Markdown: **bold**, *italic*, `code`, [link](https://…).",
                },
              },
              required: ["find", "replace"],
              additionalProperties: false,
            },
          },
        },
        required: ["document_id", "edits"],
        additionalProperties: false,
      },
      readOnly: false,
      async run(me, args) {
        const result = await suggest(me, stringArg(args, "document_id", 36), args.edits);
        return { suggestions_made: result.suggestion_ids.length, not_found: result.not_found };
      },
    },
    {
      name: "suggest_content",
      title: "Suggest new content",
      description:
        "Writes new content into a document as one suggestion under your name; people accept or reject it. Use it to draft a document " +
        "or add sections. Write Markdown: ## headings (three levels: ##, ###, ####), paragraphs, **bold**, *italic*, `code`, " +
        "[links](https://…), bullet and numbered lists (nested too), > quotes, callouts (a quote starting with [!INFO], [!WARNING] or " +
        "[!DANGER]), fenced code blocks with a language, --- rules, and tables (| a | b | with a | --- | --- | line under the header). " +
        "Raw HTML is not read. The content goes at the end of the document, or right after the top-level block that contains `after`. " +
        "In a document with no title, a first line `# Title` becomes the title.",
      inputSchema: {
        type: "object",
        properties: {
          document_id: documentIdSchema,
          markdown: { type: "string", description: "The content to add, as Markdown." },
          after: {
            type: "string",
            description: "Optional: text from the document, exactly as it reads, within one paragraph. The content goes after the block holding it.",
          },
        },
        required: ["document_id", "markdown"],
        additionalProperties: false,
      },
      readOnly: false,
      async run(me, args) {
        const after = args.after === undefined || args.after === "" ? undefined : stringArg(args, "after", 2000);
        await suggestNew(me, stringArg(args, "document_id", 36), stringArg(args, "markdown", 200_000), after);
        return "Suggested. It shows in the document as your suggestion until someone accepts or rejects it.";
      },
    },
    {
      name: "list_comments",
      title: "List comments",
      description: "The comment threads in a document's margin: the words each one is about, who said what, and whether it is resolved.",
      inputSchema: { type: "object", properties: { document_id: documentIdSchema }, required: ["document_id"], additionalProperties: false },
      readOnly: true,
      async run(me, args) {
        const documentId = stringArg(args, "document_id", 36);
        await requireRole(documentId, me, anyRole);
        const threads = await threadsOf(documentId);
        const { doc } = await authority.current(documentId);
        const quotes = new Map<string, string>();
        doc.descendants((node) => {
          if (!node.isText) return true;
          for (const mark of node.marks) {
            if (mark.type.name !== "comment") continue;
            const id = mark.attrs.thread_id as string;
            quotes.set(id, (quotes.get(id) ?? "") + node.text);
          }
          return false;
        });
        const authors = [...new Set(threads.flatMap((t) => t.comments.map((c) => c.user_id)))];
        const { rows: users } = await pool.query<{ id: string; display_name: string }>(
          "SELECT id, display_name FROM users WHERE id = ANY($1::uuid[])",
          [authors],
        );
        const names = new Map(users.map((u) => [u.id, u.display_name]));
        return threads.map((t) => ({
          thread_id: t.id,
          about: quotes.get(t.id) ?? null,
          resolved: t.resolved_at !== null,
          comments: t.comments.map((c) => ({ by: c.user_id === me.id ? "you" : (names.get(c.user_id) ?? "someone"), at: c.created_at, text: c.body })),
        }));
      },
    },
    {
      name: "add_comment",
      title: "Comment on a passage",
      description:
        "Starts a comment thread in the margin, attached to the first place `quote` appears. Use it to ask or point something out " +
        "without proposing a change. `quote` must be the document's text exactly, from within one paragraph.",
      inputSchema: {
        type: "object",
        properties: {
          document_id: documentIdSchema,
          quote: { type: "string", description: "The words the comment is about, exactly as in the document." },
          comment: { type: "string", description: "What to say." },
        },
        required: ["document_id", "quote", "comment"],
        additionalProperties: false,
      },
      readOnly: false,
      async run(me, args) {
        const threadId = await commentOn(me, stringArg(args, "document_id", 36), stringArg(args, "quote", 2000), stringArg(args, "comment").trim());
        return { thread_id: threadId };
      },
    },
    {
      name: "reply_to_comment",
      title: "Reply to a comment",
      description: "Adds a reply to a comment thread (see list_comments for the thread ids).",
      inputSchema: {
        type: "object",
        properties: { thread_id: { type: "string" }, comment: { type: "string", description: "What to say." } },
        required: ["thread_id", "comment"],
        additionalProperties: false,
      },
      readOnly: false,
      async run(me, args) {
        await reply(me, stringArg(args, "thread_id", 36), stringArg(args, "comment").trim());
        return "Replied.";
      },
    },
  ];
  const mcp = createMcp(tools, { name: "entrelinha", version: "0.1.0" });

  /** The MCP server (see mcp.ts). Agents only: whatever connects here can suggest, never edit. */
  route("POST", "/api/mcp", async ({ req, res, user }) => {
    const me = await user();
    if (me.kind !== "agent") throw forbidden("connect with an agent's token");
    let body: unknown;
    try {
      body = JSON.parse((await readBody(req, 1_000_000)).toString("utf8"));
    } catch (error) {
      if (error instanceof HttpError) throw error;
      return sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "the body is not JSON" } });
    }
    const answer = await mcp(me, body);
    if (answer === null) res.writeHead(202).end();
    else sendJson(res, 200, answer);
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
    // Restoring rewrites the text directly, which no agent may do, whatever its role.
    if (me.kind !== "person") throw forbidden("agents cannot restore versions");
    const target = field.int(await readJson(req), "version");
    const { version: current } = await authority.current(documentId);
    if (target > current) throw badRequest("that version does not exist");
    const old = await authority.docAt(documentId, target);
    const version = checkSubmit(
      await authority.submitServer(documentId, { id: me.id, role }, (doc) =>
        doc.content.eq(old.content) ? null : [new ReplaceStep(0, doc.content.size, new Slice(Fragment.from(old.content), 0, 0))],
        // The content is a version of this document: suggestions in it are their authors'.
        { trusted: true },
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
    if (deps.uploadQuotaBytes) {
      const { rows: usage } = await pool.query<{ used: string }>(
        "SELECT coalesce(sum(size), 0) AS used FROM assets WHERE created_by = $1",
        [me.id],
      );
      if (Number(usage[0]!.used) + data.length > deps.uploadQuotaBytes) {
        const mb = Math.floor(deps.uploadQuotaBytes / (1024 * 1024));
        throw new HttpError(413, "quota_exceeded", `your images already use the ${mb} MB each person may keep here`);
      }
    }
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
      // Browsers name the page a request comes from. A change asked for by a page on another
      // site (the login cookie would come along) is refused; tools send no Origin and pass.
      const origin = req.headers.origin;
      if (r.method !== "GET" && allowedOrigin && origin && origin !== allowedOrigin) {
        throw forbidden("requests from another site are refused");
      }
      let params: string[];
      try {
        params = m.slice(1).map(decodeURIComponent);
      } catch {
        throw badRequest("malformed address");
      }
      await r.handler({ req, res, url, params, user });
      return true;
    }
    if (pathMatched) throw new HttpError(405, "method_not_allowed");
    return false;
  };
}
