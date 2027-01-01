import { createKit, listSuggestions } from "@entrelinha/schema";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Transform } from "prosemirror-transform";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { authenticate, claimPendingShares, createSession, deleteExpiredSessions, renewPersonalAgent, type OidcLogin } from "./auth.js";
import { Authority } from "./authority.js";
import type { Directory, DirectoryPerson } from "./directory.js";
import { EXTENSIONS } from "./extensions.js";
import type { Hub } from "./hub.js";
import { createRouter } from "./routes.js";
import { createDocument, createTestDatabase, createUser, databaseUrl } from "./test-db.js";

const kit = createKit(EXTENSIONS);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

describe.skipIf(!databaseUrl)("HTTP API", () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let server: ReturnType<typeof createApp>;
  let authority: Authority;
  let assetsDir: string;
  let base: string;
  let alice: string;
  let bob: string;
  const cookies = new Map<string, string>();
  const membersChanged: string[] = [];
  /** The organisation's directory, as the tests need it; `down` makes it fail. */
  const colleagues: DirectoryPerson[] = [];
  let directoryDown = false;
  const directory: Directory = {
    async search(q) {
      if (directoryDown) throw new Error("directory down");
      return colleagues.filter((p) => p.name.toLowerCase().startsWith(q.toLowerCase()));
    },
    async get(id) {
      if (directoryDown) throw new Error("directory down");
      return colleagues.find((p) => p.id === id) ?? null;
    },
  };

  beforeAll(async () => {
    db = await createTestDatabase();
    assetsDir = await mkdtemp(path.join(tmpdir(), "entrelinha-assets-"));
    authority = new Authority(db.pool, kit);
    const hub = {
      threadsChanged: async () => {},
      membersChanged: async (documentId: string) => void membersChanged.push(documentId),
      accessChanged: async () => {},
    } as unknown as Hub;
    // The router needs the address, and the address needs the server: bind the router late.
    let api: ReturnType<typeof createRouter> | undefined;
    server = createApp({ db: db.pool, staticDir: undefined, api: (req, res, url) => api!(req, res, url) });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    api = createRouter({
      pool: db.pool,
      authority,
      hub,
      login: { issuer: "test" } as unknown as OidcLogin,
      assetsDir,
      publicUrl: base,
      uploadQuotaBytes: PNG.length * 2 + 1,
      sessionDays: 30,
      directory,
    });

    alice = await createUser(db.pool, "alice");
    bob = await createUser(db.pool, "bob");
    for (const id of [alice, bob]) cookies.set(id, (await createSession(db.pool, id, false)).split(";")[0]!);
  });
  afterAll(async () => {
    await new Promise((resolve) => server?.close(resolve));
    await db?.drop();
    if (assetsDir) await rm(assetsDir, { recursive: true, force: true });
  });

  function call(as: string | { token: string }, method: string, url: string, init: { json?: unknown; body?: Buffer; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { ...init.headers };
    if (typeof as === "string") headers.cookie = cookies.get(as)!;
    else headers.authorization = `Bearer ${as.token}`;
    if (init.json !== undefined) headers["content-type"] = "application/json";
    return fetch(base + url, {
      method,
      headers,
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body ? new Uint8Array(init.body) : null,
    });
  }

  it("refuses changes asked for by a page on another site", async () => {
    const documentId = await createDocument(db.pool, alice);
    const from = (origin: string) =>
      call(alice, "POST", `/api/documents/${documentId}/versions`, { json: { name: "v" }, headers: { origin } });
    expect((await from("https://elsewhere.example")).status).toBe(403);
    expect((await from(base)).status).toBe(201);
    // Reading is not a change, and tools send no Origin at all.
    expect((await call(alice, "GET", "/api/documents", { headers: { origin: "https://elsewhere.example" } })).status).toBe(200);
    expect((await call(alice, "POST", `/api/documents/${documentId}/versions`, { json: { name: "w" } })).status).toBe(201);
  });

  it("keeps an agent from restoring a version, even one with the editor role", async () => {
    const documentId = await createDocument(db.pool, alice);
    const agent = (await (await call(alice, "POST", "/api/agents", { json: { name: "Editor" } })).json()) as { id: string; token: string };
    expect((await call(alice, "PUT", `/api/documents/${documentId}/members`, { json: { user_id: agent.id, role: "editor" } })).status).toBe(200);
    await authority.submitServer(documentId, { id: alice, role: "owner" }, (doc) => new Transform(doc).insert(1, kit.schema.text("New ")).steps);
    const title = async () => (await authority.current(documentId)).doc.firstChild!.textContent;

    expect((await call(agent, "POST", `/api/documents/${documentId}/restore`, { json: { version: 0 } })).status).toBe(403);
    expect(await title()).toBe("New Test");
    expect((await call(alice, "POST", `/api/documents/${documentId}/restore`, { json: { version: 0 } })).status).toBe(200);
    expect(await title()).toBe("Test");
    await call(alice, "DELETE", `/api/agents/${agent.id}`);
  });

  it("revokes an agent: its token stops working and it leaves its documents", async () => {
    const documentId = await createDocument(db.pool, alice);
    const created = (await (await call(alice, "POST", "/api/agents", { json: { name: "Reviewer" } })).json()) as { id: string; token: string };
    expect((await call(alice, "PUT", `/api/documents/${documentId}/members`, { json: { user_id: created.id, role: "commenter" } })).status).toBe(200);
    expect((await call(created, "GET", "/api/me")).status).toBe(200);

    // Only the person who made it may revoke it.
    expect((await call(bob, "DELETE", `/api/agents/${created.id}`)).status).toBe(404);
    membersChanged.length = 0;
    expect((await call(alice, "DELETE", `/api/agents/${created.id}`)).status).toBe(204);

    expect((await call(created, "GET", "/api/me")).status).toBe(401);
    expect(membersChanged).toEqual([documentId]);
    expect(await (await call(alice, "GET", "/api/agents")).json()).toEqual([]);
    const info = (await (await call(alice, "GET", `/api/documents/${documentId}`)).json()) as { members: Array<{ id: string }> };
    expect(info.members.map((m) => m.id)).toEqual([alice]);
    // It cannot be added back, and its name is still known for what it wrote.
    expect((await call(alice, "PUT", `/api/documents/${documentId}/members`, { json: { user_id: created.id, role: "commenter" } })).status).toBe(404);
    expect(await (await call(alice, "GET", `/api/users?ids=${created.id}`)).json()).toMatchObject([{ display_name: "Reviewer" }]);
  });

  it("keeps an owner when two owners remove or demote each other at once", async () => {
    for (const method of ["DELETE", "PUT"]) {
      for (let i = 0; i < 5; i++) {
        const documentId = await createDocument(db.pool, alice);
        const members = `/api/documents/${documentId}/members`;
        await call(alice, "PUT", members, { json: { user_id: bob, role: "owner" } });
        const against = (me: string, other: string) =>
          method === "DELETE" ? call(me, "DELETE", `${members}/${other}`) : call(me, "PUT", members, { json: { user_id: other, role: "viewer" } });
        await Promise.all([against(alice, bob), against(bob, alice)]);
        const { rows } = await db.pool.query("SELECT 1 FROM document_members WHERE document_id = $1 AND role = 'owner'", [documentId]);
        expect(rows).toHaveLength(1);
      }
    }
  });

  it("refuses text the database cannot store, and takes an emoji swapped for a similar one", async () => {
    const documentId = await createDocument(db.pool, alice, "So 😀 good");
    const suggest = (find: string, replace: string) =>
      call(alice, "POST", `/api/documents/${documentId}/suggestions`, { json: { edits: [{ find, replace }] } });
    for (const bad of ["a\0b", "\ud83d"]) expect((await suggest("good", bad)).status).toBe(400);
    // Half an emoji deleted: the step itself holds no text, but what it leaves does.
    const cut = await authority.submitServer(documentId, { id: alice, role: "owner" }, (doc) => new Transform(doc).delete(4, 5).steps);
    expect(cut).toMatchObject({ ok: false, reason: "invalid" });
    expect((await suggest("So 😀 good", "So 😁 good")).status).toBe(201);
    expect(listSuggestions((await authority.current(documentId)).doc)).toMatchObject([{ deleted: "😀", inserted: "😁" }]);
  });

  it("names an exported file after the title, accents included", async () => {
    const documentId = await createDocument(db.pool, alice, "Descrição da ação");
    const res = await call(alice, "GET", `/api/documents/${documentId}/export.md`);
    expect(res.headers.get("content-disposition")).toBe(
      `attachment; filename="Descricao da acao.md"; filename*=UTF-8''${encodeURIComponent("Descrição da ação")}.md`,
    );
  });

  it("finds people whose provider ends its address in a slash", async () => {
    const documentId = await createDocument(db.pool, alice);
    const members = `/api/documents/${documentId}/members`;
    expect((await call(alice, "PUT", members, { json: { email: "nuno@example.com", role: "editor" } })).status).toBe(202);
    const { rows } = await db.pool.query<{ id: string }>(
      "INSERT INTO users (oidc_issuer, oidc_subject, email, display_name) VALUES ('test/', 'nuno', 'nuno@example.com', 'Nuno Slash') RETURNING id",
    );
    const nuno = rows[0]!.id;
    expect(await claimPendingShares(db.pool, nuno, "test/", "nuno@example.com", null)).toEqual([documentId]);
    expect(await (await call(alice, "PUT", members, { json: { email: "nuno@example.com", role: "viewer" } })).json()).toEqual({ user_id: nuno, role: "viewer" });
    expect(await (await call(alice, "GET", "/api/people?q=nuno")).json()).toMatchObject({ people: [{ user_id: nuno }] });
  });

  it("lets an owner step down once someone else owns the document", async () => {
    const documentId = await createDocument(db.pool, alice);
    const setRole = (as: string, user_id: string, role: string) =>
      call(as, "PUT", `/api/documents/${documentId}/members`, { json: { user_id, role } });
    const alone = await setRole(alice, alice, "editor");
    expect(alone.status).toBe(400);
    expect(((await alone.json()) as { message: string }).message).toMatch(/someone else an owner/);

    expect((await setRole(alice, bob, "owner")).status).toBe(200);
    expect((await setRole(alice, alice, "editor")).status).toBe(200);
    // Bob is now the only owner, so he cannot step down either.
    expect((await setRole(bob, bob, "viewer")).status).toBe(400);
  });

  it("limits how much one person may upload", async () => {
    const upload = (as: string) => call(as, "POST", "/api/assets", { body: PNG, headers: { "content-type": "image/png" } });
    expect((await upload(bob)).status).toBe(201);
    expect((await upload(bob)).status).toBe(201);
    const third = await upload(bob);
    expect(third.status).toBe(413);
    expect(((await third.json()) as { error: string }).error).toBe("quota_exceeded");
    // The limit is each person's own.
    expect((await upload(alice)).status).toBe(201);
  });

  it("deletes a deleted document's images, unless another document uses them", async () => {
    await db.pool.query("DELETE FROM assets");
    for (const file of await readdir(assetsDir)) await rm(path.join(assetsDir, file));
    const upload = async () =>
      ((await (await call(alice, "POST", "/api/assets", { body: PNG, headers: { "content-type": "image/png" } })).json()) as { id: string }).id;
    const [onlyHere, shared] = [await upload(), await upload()];
    const doomed = await createDocument(db.pool, alice);
    const kept = await createDocument(db.pool, alice);
    const insert = (documentId: string, assetId: string) =>
      authority.submitServer(documentId, { id: alice, role: "owner" }, (doc) => {
        const image = kit.schema.nodes.image!.create({ asset_id: assetId });
        return [...new Transform(doc).insert(doc.content.size, image).steps];
      });
    expect(await insert(doomed, onlyHere)).toMatchObject({ ok: true });
    expect(await insert(doomed, shared)).toMatchObject({ ok: true });
    expect(await insert(kept, shared)).toMatchObject({ ok: true });

    expect((await call(alice, "DELETE", `/api/documents/${doomed}`)).status).toBe(204);
    await expect.poll(() => readdir(assetsDir)).toEqual([shared]);
    const { rows } = await db.pool.query("SELECT id FROM assets");
    expect(rows).toEqual([{ id: shared }]);
  });

  it("suggests people to share with: accounts first, then the rest of the directory", async () => {
    const dora = "0a0a0a0a-0000-4000-8000-00000000d07a";
    colleagues.push({ id: dora, name: "Dora Directory", email: "dora@example.com" });
    // Bob is in the directory too, but has an account: he is listed once, as that account.
    colleagues.push({ id: "0b0b0b0b-0000-4000-8000-0000000000b0", name: "Bob", email: "BOB@example.com" });
    const search = async (q: string) =>
      (await (await call(alice, "GET", `/api/people?q=${encodeURIComponent(q)}`)).json()) as { people: object[]; directory: boolean };

    expect(await search("bo")).toEqual({ people: [{ user_id: bob, name: "bob", email: "bob@example.com" }], directory: true });
    expect(await search("dor")).toEqual({ people: [{ directory_id: dora, name: "Dora Directory", email: "dora@example.com" }], directory: true });
    // Never yourself, nothing for one letter, and "%" is a character, not a wildcard.
    expect((await search("alice")).people).toEqual([]);
    expect((await search("b")).people).toEqual([]);
    expect((await search("%%")).people).toEqual([]);

    // Without the directory, the people who have logged in are still found.
    directoryDown = true;
    expect(await search("bo")).toEqual({ people: [{ user_id: bob, name: "bob", email: "bob@example.com" }], directory: false });
    directoryDown = false;
  });

  it("holds a share for someone who has not logged in, until they do", async () => {
    const documentId = await createDocument(db.pool, alice);
    const share = (body: object) => call(alice, "PUT", `/api/documents/${documentId}/members`, { json: body });
    const info = async (as: string) =>
      (await (await call(as, "GET", `/api/documents/${documentId}`)).json()) as { members: Array<{ id: string; role: string }>; pending: object[] };

    // By typed address, and picked from the directory (whose address is the directory's).
    const typed = await share({ email: "Erin@Example.com", role: "editor" });
    expect(typed.status).toBe(202);
    expect(await typed.json()).toEqual({ pending: true, email: "erin@example.com", role: "editor" });
    const fred = "0f0f0f0f-0000-4000-8000-0000000000f0";
    colleagues.push({ id: fred, name: "Fred Directory", email: "fred.upn@example.com" });
    expect((await share({ directory_id: fred, role: "viewer" })).status).toBe(202);
    expect((await info(alice)).pending).toEqual([
      { email: "erin@example.com", display_name: null, role: "editor" },
      { email: "fred.upn@example.com", display_name: "Fred Directory", role: "viewer" },
    ]);

    // Not for owners, not for things that are no address, not for people the directory lacks.
    expect((await share({ email: "gil@example.com", role: "owner" })).status).toBe(400);
    expect((await share({ email: "not an address", role: "viewer" })).status).toBe(400);
    expect((await share({ directory_id: "00000000-0000-4000-8000-000000000000", role: "viewer" })).status).toBe(404);
    // Picking someone who has an account shares at once.
    colleagues.push({ id: "0c0c0c0c-0000-4000-8000-0000000000c0", name: "Bob", email: "bob@example.com" });
    expect((await share({ directory_id: "0c0c0c0c-0000-4000-8000-0000000000c0", role: "commenter" })).status).toBe(200);
    expect((await info(alice)).members.map((m) => m.role).sort()).toEqual(["commenter", "owner"]);
    // Bob is not the owner: he does not see who else was invited.
    expect((await info(bob)).pending).toEqual([]);

    // The role can change and the share can be taken back while it waits.
    expect((await share({ email: "erin@example.com", role: "commenter" })).status).toBe(202);
    expect((await call(alice, "DELETE", `/api/documents/${documentId}/pending?email=${encodeURIComponent("fred.upn@example.com")}`)).status).toBe(204);
    expect((await info(alice)).pending).toEqual([{ email: "erin@example.com", display_name: null, role: "commenter" }]);

    // Erin logs in: under another provider nothing happens; under this one she gets the document.
    const erin = await createUser(db.pool, "erin");
    expect(await claimPendingShares(db.pool, erin, "another-provider", "erin@example.com", null)).toEqual([]);
    expect(await claimPendingShares(db.pool, erin, "test", "ERIN@example.com", null)).toEqual([documentId]);
    const after = await info(alice);
    expect(after.pending).toEqual([]);
    expect(after.members.find((m) => m.id === erin)).toMatchObject({ role: "commenter" });
    expect(await claimPendingShares(db.pool, erin, "test", "erin@example.com", null)).toEqual([]);
  });

  it("recognises a person picked from the directory by its id, whatever address they log in with", async () => {
    const documentId = await createDocument(db.pool, alice);
    const hugo = "0d0d0d0d-0000-4000-8000-00000000d0d0";
    colleagues.push({ id: hugo, name: "Hugo Directory", email: "hugo.old@example.com" });
    expect((await call(alice, "PUT", `/api/documents/${documentId}/members`, { json: { directory_id: hugo, role: "editor" } })).status).toBe(202);
    const account = await createUser(db.pool, "hugo");
    expect(await claimPendingShares(db.pool, account, "test", "hugo.new@example.com", hugo)).toEqual([documentId]);
  });

  describe("an assistant connected as someone's personal agent (MCP)", () => {
    let mine: string;
    let readOnly: string;
    let notMine: string;
    let agent: { token: string };
    let nextId = 1;

    /** One JSON-RPC call to the MCP server; returns the result, or the whole answer on error. */
    async function rpc(as: string | { token: string }, method: string, params?: object) {
      const res = await call(as, "POST", "/api/mcp", { json: { jsonrpc: "2.0", id: nextId++, method, ...(params ? { params } : {}) } });
      const body = (await res.json()) as { result?: any; error?: any };
      return { status: res.status, ...body };
    }
    /** Calls a tool; returns what it said, parsed when it is JSON, and whether it refused. */
    async function tool(name: string, args: object = {}) {
      const { result } = await rpc(agent, "tools/call", { name, arguments: args });
      const text: string = result.content[0].text;
      let value: any = text;
      try {
        value = JSON.parse(text);
      } catch {
        // plain text
      }
      return { value, refused: result.isError === true };
    }

    beforeAll(async () => {
      mine = await createDocument(db.pool, alice, "Plan");
      await authority.submitServer(mine, { id: alice, role: "owner" }, (doc) => [
        ...new Transform(doc).insert(doc.content.size - 1, kit.schema.text("We ship teh product in March.")).steps,
      ]);
      readOnly = await createDocument(db.pool, bob, "Bob's notes");
      await db.pool.query("INSERT INTO document_members VALUES ($1, $2, 'viewer')", [readOnly, alice]);
      notMine = await createDocument(db.pool, bob, "Private");
      agent = (await (await call(alice, "POST", "/api/personal-agent/token")).json()) as { token: string };
    });

    it("is named after its person and speaks MCP", async () => {
      expect(await (await call(alice, "GET", "/api/personal-agent")).json()).toMatchObject({
        active: true,
        name: "alice · Agent",
        mcp_url: `${base}/api/mcp`,
      });
      const hello = await rpc(agent, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
      expect(hello.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "entrelinha" } });
      expect(hello.result.instructions).toContain("alice · Agent");
      // A version this server does not know is answered with the newest one it does.
      expect((await rpc(agent, "initialize", { protocolVersion: "1999-01-01" })).result.protocolVersion).toBe("2025-06-18");

      const notification = await call(agent, "POST", "/api/mcp", { json: { jsonrpc: "2.0", method: "notifications/initialized" } });
      expect(notification.status).toBe(202);
      const listed = await rpc(agent, "tools/list");
      expect(listed.result.tools.map((t: { name: string }) => t.name)).toEqual([
        "list_documents",
        "read_document",
        "suggest_edits",
        "suggest_content",
        "list_comments",
        "add_comment",
        "reply_to_comment",
      ]);
      expect((await rpc(agent, "no/such/method")).error.code).toBe(-32601);
      expect((await rpc(agent, "tools/call", { name: "delete_everything" })).error.code).toBe(-32602);
    });

    it("is for agents only, and not a member of anything", async () => {
      expect((await rpc(alice, "tools/list")).status).toBe(403);
      expect((await call({ token: "not-a-token" }, "POST", "/api/mcp", { json: {} })).status).toBe(401);
      const me = (await (await call(agent, "GET", "/api/me")).json()) as { id: string; kind: string };
      expect(me.kind).toBe("agent");
      expect(await (await call(alice, "GET", "/api/agents")).json()).toEqual([]);
      const add = await call(alice, "PUT", `/api/documents/${mine}/members`, { json: { user_id: me.id, role: "commenter" } });
      expect(add.status).toBe(400);
    });

    it("sees its person's documents, as a commenter at most", async () => {
      const { value } = await tool("list_documents");
      const roles = Object.fromEntries(value.map((d: { document_id: string; role: string }) => [d.document_id, d.role]));
      expect(roles[mine]).toBe("commenter"); // Alice owns it
      expect(roles[readOnly]).toBe("viewer");
      expect(roles[notMine]).toBeUndefined();
      expect(value.find((d: { document_id: string }) => d.document_id === mine)).toMatchObject({ title: "Plan", url: `${base}/d/${mine}` });

      expect((await tool("read_document", { document_id: mine })).value).toContain("We ship teh product in March.");
      expect((await tool("read_document", { document_id: readOnly })).refused).toBe(false);
      expect((await tool("read_document", { document_id: notMine })).refused).toBe(true);
    });

    it("suggests under its own name and cannot change text directly", async () => {
      const made = await tool("suggest_edits", { document_id: mine, edits: [{ find: "teh", replace: "the" }, { find: "no such words", replace: "x" }] });
      expect(made).toEqual({ value: { suggestions_made: 1, not_found: ["no such words"] }, refused: false });
      const me = (await (await call(agent, "GET", "/api/me")).json()) as { id: string };
      const { doc } = await authority.current(mine);
      expect(listSuggestions(doc)).toMatchObject([{ authorId: me.id, deleted: "teh", inserted: "the" }]);
      expect(doc.textContent).toContain("teh"); // still there until a person decides
      expect((await tool("read_document", { document_id: mine })).value).toContain("{--teh--}{++the++}");

      // Where its person can only read, it can only read.
      const refused = await tool("suggest_edits", { document_id: readOnly, edits: [{ find: "Bob", replace: "Rob" }] });
      expect(refused).toMatchObject({ refused: true, value: expect.stringMatching(/viewer/) });
      expect((await tool("suggest_edits", { document_id: mine, edits: [] })).refused).toBe(true);
      // Restoring a version is editing: not for agents, whatever their person may do.
      expect((await call(agent, "POST", `/api/documents/${mine}/restore`, { json: { version: 0 } })).status).toBe(403);
      expect((await call(agent, "DELETE", `/api/documents/${mine}`)).status).toBe(403);
    });

    it("writes new content with the editor's blocks, tables included, as a suggestion", async () => {
      const draft = await createDocument(db.pool, alice);
      const markdown = "# Launch plan\n\n## Dates\n\nWe ship in **March**.\n\n| Step | Owner |\n| --- | --- |\n| Build | Ana |\n\n> [!WARNING]\n> Not final.";
      expect(await tool("suggest_content", { document_id: draft, markdown })).toMatchObject({ refused: false });
      const { doc } = await authority.current(draft);
      // The document already has a title, so "# Launch plan" is an ordinary heading.
      expect(doc.firstChild!.textContent).toBe("Test");
      const kinds: string[] = [];
      doc.forEach((block) => kinds.push(block.type.name));
      expect(kinds).toEqual(["title", "heading", "heading", "paragraph", "table", "callout"]);
      const me = (await (await call(agent, "GET", "/api/me")).json()) as { id: string };
      expect(listSuggestions(doc)).toMatchObject([{ authorId: me.id, deleted: "" }]);

      expect(await tool("suggest_content", { document_id: draft, markdown: "Before the table.", after: "We ship in" })).toMatchObject({ refused: false });
      expect((await tool("read_document", { document_id: draft })).value).toMatch(/March.*\n\n\{\+\+Before the table\.\+\+\}\n\n\|/);
      const bold = await tool("suggest_edits", { document_id: draft, edits: [{ find: "Not final.", replace: "*Not* final.", formatted: true }] });
      expect(bold.value).toMatchObject({ suggestions_made: 1, not_found: [] });

      expect((await tool("suggest_content", { document_id: draft, markdown: "x", after: "no such text" })).refused).toBe(true);
      expect((await tool("suggest_content", { document_id: draft, markdown: "   " })).refused).toBe(true);
      expect((await tool("suggest_content", { document_id: readOnly, markdown: "x" })).refused).toBe(true);
    });

    it("comments on a passage and replies in threads", async () => {
      const missing = await tool("add_comment", { document_id: mine, quote: "words that are not there", comment: "?" });
      expect(missing.refused).toBe(true);
      const { rows: none } = await db.pool.query("SELECT 1 FROM comment_threads WHERE document_id = $1", [mine]);
      expect(none).toEqual([]);

      const added = await tool("add_comment", { document_id: mine, quote: "in March", comment: "Is the date firm?" });
      expect(added.refused).toBe(false);
      await call(alice, "POST", `/api/threads/${added.value.thread_id}/comments`, { json: { body: "Yes." } });
      expect((await tool("reply_to_comment", { thread_id: added.value.thread_id, comment: "Thanks." })).refused).toBe(false);
      expect((await tool("list_comments", { document_id: mine })).value).toMatchObject([
        {
          thread_id: added.value.thread_id,
          about: "in March",
          resolved: false,
          comments: [
            { by: "you", text: "Is the date firm?" },
            { by: "alice", text: "Yes." },
            { by: "you", text: "Thanks." },
          ],
        },
      ]);
    });

    it("stops with its token: replaced, expired, or turned off", async () => {
      const works = async (who: { token: string }) => (await call(who, "GET", "/api/me")).status === 200;
      const newer = (await (await call(alice, "POST", "/api/personal-agent/token")).json()) as { token: string };
      expect([await works(agent), await works(newer)]).toEqual([false, true]);
      agent = newer;

      // Its person has not logged in for too long: the token ends. Their next login revives it.
      await db.pool.query("UPDATE users SET token_expires_at = now() - interval '1 minute' WHERE personal_of = $1", [alice]);
      expect(await works(agent)).toBe(false);
      expect(await (await call(alice, "GET", "/api/personal-agent")).json()).toMatchObject({ active: false });
      await renewPersonalAgent(db.pool, alice, "Alice Renamed", 30);
      expect(await works(agent)).toBe(true);
      expect(await (await call(alice, "GET", "/api/personal-agent")).json()).toMatchObject({ active: true, name: "Alice Renamed · Agent" });

      expect((await call(alice, "DELETE", "/api/personal-agent")).status).toBe(204);
      expect(await works(agent)).toBe(false);
      // What it suggested is still there, under its name.
      expect(listSuggestions((await authority.current(mine)).doc)).toHaveLength(1);
    });
  });

  it("clears out sessions that have ended", async () => {
    const carol = await createUser(db.pool, "carol");
    const cookie = (await createSession(db.pool, carol, false, 7)).split(";")[0]!;
    const who = () => authenticate(db.pool, { headers: { cookie } } as never);
    expect(await who()).toMatchObject({ id: carol });
    expect(await deleteExpiredSessions(db.pool)).toBe(0);

    await db.pool.query("UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE user_id = $1", [carol]);
    expect(await who()).toBeNull();
    expect(await deleteExpiredSessions(db.pool)).toBe(1);
  });
});
