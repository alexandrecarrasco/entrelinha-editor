/**
 * End-to-end test against a running stack (docker compose up), through the public
 * HTTP and WebSocket API, with real logins through the identity provider.
 *
 *   E2E_URL=http://localhost:8080 DEV_NETWORK=host scripts/dev pnpm --filter @entrelinha/server exec vitest run src/e2e.test.ts
 */
import { createKit, findSuggestionRanges, listSuggestions, resolveSuggestions } from "@entrelinha/schema";
import { EXTENSIONS } from "./extensions.js";

// The same kit as the server under test.
const kit = createKit(EXTENSIONS);
const { schema } = kit;
const createEmptyDoc = (title: string) => kit.createEmptyDoc(title);
import { collab, getVersion, receiveTransaction, sendableSteps } from "prosemirror-collab";
import type { Node as PMNode } from "prosemirror-model";
import { EditorState, TextSelection, type Transaction } from "prosemirror-state";
import { Step } from "prosemirror-transform";
import { describe, expect, it } from "vitest";
import WebSocket from "ws";

const BASE = process.env.E2E_URL;

/** A cookie jar and fetch that follows redirects by hand, across the app and the provider. */
class Browser {
  private cookies = new Map<string, Map<string, string>>();

  private jar(url: URL) {
    let jar = this.cookies.get(url.host);
    if (!jar) this.cookies.set(url.host, (jar = new Map()));
    return jar;
  }

  cookieHeader(url: string) {
    return [...this.jar(new URL(url)).entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  async fetch(url: string, init: RequestInit = {}, redirects = 10): Promise<Response> {
    const target = new URL(url);
    const res = await fetch(target, {
      ...init,
      redirect: "manual",
      headers: { ...(init.headers as Record<string, string>), cookie: this.cookieHeader(url) },
    });
    for (const set of res.headers.getSetCookie()) {
      const [pair] = set.split(";");
      const i = pair!.indexOf("=");
      const name = pair!.slice(0, i);
      const value = pair!.slice(i + 1);
      if (/max-age=0/i.test(set)) this.jar(target).delete(name);
      else this.jar(target).set(name, value);
    }
    const location = res.headers.get("location");
    if (location && res.status >= 300 && res.status < 400 && redirects > 0) {
      return this.fetch(new URL(location, target).href, {}, redirects - 1);
    }
    return res;
  }

  async login(email: string) {
    const page = await this.fetch(`${BASE}/api/auth/login?return_to=/`);
    const html = await page.text();
    const action = /<form[^>]*action="([^"]+)"/.exec(html)?.[1];
    if (!action) throw new Error(`no login form: ${html.slice(0, 300)}`);
    const done = await this.fetch(new URL(action.replace(/&amp;/g, "&"), page.url || "http://localhost:5556").href, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ login: email, password: "password" }).toString(),
    });
    expect(done.status).toBe(200);
    const me = await this.api<{ id: string; display_name: string }>("GET", "/api/me");
    return me;
  }

  async api<T = any>(method: string, path: string, body?: unknown, expected?: number): Promise<T> {
    const res = await this.fetch(`${BASE}${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
    });
    const text = await res.text();
    if (expected !== undefined) expect(res.status, text).toBe(expected);
    else if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text}`);
    return (text ? JSON.parse(text) : undefined) as T;
  }
}

/** A collaborative editor over the real WebSocket, as the web app runs it. */
class Editor {
  state!: EditorState;
  role = "";
  errors: string[] = [];
  private socket: WebSocket;
  private inFlight = false;
  private early: any[] = [];
  private ready: Promise<void>;
  /** Given by the server on joining: it starts with the user's id. */
  clientId = "";

  constructor(browser: Browser, documentId: string) {
    const url = `${BASE!.replace(/^http/, "ws")}/api/ws`;
    this.socket = new WebSocket(url, { headers: { cookie: browser.cookieHeader(BASE!) } });
    this.ready = new Promise((resolve, reject) => {
      this.socket.on("open", () => this.send({ type: "join", document_id: documentId }));
      this.socket.on("error", reject);
      this.socket.on("message", (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === "init") {
          this.clientId = msg.client_id;
          this.state = EditorState.create({
            doc: schema.nodeFromJSON(msg.doc),
            plugins: [collab({ version: msg.version, clientID: this.clientId })],
          });
          this.role = msg.role;
          for (const m of this.early) this.receive(m);
          resolve();
        } else if (msg.type === "steps") {
          if (!this.state) this.early.push(msg);
          else this.receive(msg);
        } else if (msg.type === "rejected") {
          this.inFlight = false;
          if (getVersion(this.state) >= msg.version) this.flush();
        } else if (msg.type === "error") {
          this.errors.push(msg.message);
          this.inFlight = false;
        }
      });
    });
  }

  opened() {
    return this.ready;
  }

  private send(msg: unknown) {
    this.socket.send(JSON.stringify(msg));
  }

  private receive(msg: { version: number; steps: Array<{ step: unknown; client_id: string }> }) {
    const local = getVersion(this.state);
    const fresh = msg.steps.slice(local - msg.version);
    if (msg.version > local || fresh.length === 0) return;
    this.state = this.state.apply(
      receiveTransaction(
        this.state,
        fresh.map((s) => Step.fromJSON(schema, s.step)),
        fresh.map((s) => s.client_id),
      ),
    );
    if (fresh.some((s) => s.client_id === this.clientId)) this.inFlight = false;
    this.flush();
  }

  apply(tr: Transaction) {
    this.state = this.state.apply(tr);
    this.flush();
  }

  typeAt(pos: number, text: string) {
    const sel = TextSelection.near(this.state.doc.resolve(Math.min(pos, this.state.doc.content.size - 1)));
    this.apply(this.state.tr.setSelection(sel).insertText(text));
  }

  flush() {
    if (this.inFlight) return;
    const sendable = sendableSteps(this.state);
    if (!sendable) return;
    this.inFlight = true;
    this.send({ type: "steps", version: sendable.version, steps: sendable.steps.map((s) => s.toJSON()) });
  }

  get pending() {
    return Boolean(sendableSteps(this.state)) || this.inFlight;
  }

  close() {
    this.socket.close();
  }
}

async function until(check: () => boolean, what: string, ms = 10_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

function bodyStart(doc: PMNode) {
  return doc.firstChild!.nodeSize + 1;
}

describe.skipIf(!BASE)("entrelinha end to end", () => {
  const alice = new Browser();
  const bob = new Browser();
  let aliceId: string;
  let bobId: string;
  let documentId: string;

  it("logs people in through the identity provider", async () => {
    aliceId = (await alice.login("alice@example.com")).id;
    bobId = (await bob.login("bob@example.com")).id;
    expect(aliceId).not.toBe(bobId);
    await new Browser().api("GET", "/api/me", undefined, 401);
  });

  it("creates a document and shares it", async () => {
    documentId = (await alice.api<{ id: string }>("POST", "/api/documents", { title: "E2E plan" })).id;
    await bob.api("GET", `/api/documents/${documentId}`, undefined, 404);
    await alice.api("PUT", `/api/documents/${documentId}/members`, { email: "bob@example.com", role: "editor" });
    const info = await bob.api("GET", `/api/documents/${documentId}`);
    expect(info.role).toBe("editor");
  });

  it("makes two simultaneous editors converge, with every step stamped by its author", async () => {
    const a = new Editor(alice, documentId);
    const b = new Editor(bob, documentId);
    await Promise.all([a.opened(), b.opened()]);
    for (let i = 0; i < 40; i++) {
      const who = i % 2 === 0 ? a : b;
      const size = who.state.doc.content.size;
      const start = bodyStart(who.state.doc);
      who.typeAt(start + ((i * 7) % Math.max(1, size - start)), i % 2 === 0 ? "a" : "b");
      if (i % 5 === 0) await new Promise((r) => setTimeout(r, 5));
    }
    await until(() => !a.pending && !b.pending && getVersion(a.state) === getVersion(b.state), "convergence");
    expect(a.state.doc.eq(b.state.doc)).toBe(true);
    expect(a.state.doc.textContent.replace("E2E plan", "")).toHaveLength(40);

    const history = await alice.api("GET", `/api/documents/${documentId}/compare?from=0`);
    const authors = new Set(history.steps.map((s: { user_id: string }) => s.user_id));
    expect(authors).toEqual(new Set([aliceId, bobId]));
    a.close();
    b.close();
  });

  it("refuses steps from a viewer who forces them", async () => {
    await alice.api("PUT", `/api/documents/${documentId}/members`, { user_id: bobId, role: "viewer" });
    const b = new Editor(bob, documentId);
    await b.opened();
    expect(b.role).toBe("viewer");
    const before = getVersion(b.state);
    b.typeAt(bodyStart(b.state.doc), "sneaky");
    await until(() => b.errors.length > 0, "an error");
    expect(b.errors[0]).toMatch(/role/);
    const { current } = await alice.api("GET", `/api/documents/${documentId}/versions`);
    expect(current).toBe(before);
    b.close();
  });

  it("keeps a comment anchored while someone edits around it, then resolves it", async () => {
    await alice.api("PUT", `/api/documents/${documentId}/members`, { user_id: bobId, role: "editor" });
    const a = new Editor(alice, documentId);
    const b = new Editor(bob, documentId);
    await Promise.all([a.opened(), b.opened()]);

    const start = bodyStart(a.state.doc);
    a.apply(a.state.tr.insertText("Commented words here. ", start));
    await until(() => !a.pending && b.state.doc.eq(a.state.doc), "text to arrive");

    const threadId = crypto.randomUUID();
    await alice.api("POST", `/api/documents/${documentId}/threads`, { id: threadId, body: "Is this right?" }, 201);
    a.apply(a.state.tr.addMark(start, start + 15, schema.marks.comment!.create({ thread_id: threadId })));
    await until(() => !a.pending && b.state.doc.eq(a.state.doc), "comment mark to arrive");

    // Bob types before and inside the commented text.
    b.typeAt(start, "Prefix. ");
    b.typeAt(start + 8 + 5, "ZZ");
    await until(() => !b.pending && a.state.doc.eq(b.state.doc), "edits around the comment");
    let anchored = "";
    a.state.doc.descendants((node) => {
      if (node.isText && node.marks.some((m) => m.attrs.thread_id === threadId)) anchored += node.text;
    });
    expect(anchored).toBe("CommeZZnted words");

    await bob.api("POST", `/api/threads/${threadId}/comments`, { body: "Yes." }, 201);
    await bob.api("POST", `/api/threads/${threadId}/resolve`, undefined, 204);
    await until(() => {
      let found = false;
      a.state.doc.descendants((n) => {
        if (n.marks.some((m) => m.type.name === "comment")) found = true;
      });
      return !found;
    }, "the mark to be removed");
    const threads = await alice.api("GET", `/api/documents/${documentId}/threads`);
    expect(threads[0].comments.map((c: { body: string }) => c.body)).toEqual(["Is this right?", "Yes."]);
    expect(threads[0].resolved_at).not.toBeNull();
    a.close();
    b.close();
  });

  it("lands an AI agent's edit as a suggestion attributed to the agent", async () => {
    const agent = await alice.api<{ id: string; token: string }>("POST", "/api/agents", { name: "Proofreader" }, 201);
    await alice.api("PUT", `/api/documents/${documentId}/members`, { user_id: agent.id, role: "commenter" });
    const a = new Editor(alice, documentId);
    await a.opened();

    const res = await fetch(`${BASE}/api/documents/${documentId}/suggestions`, {
      method: "POST",
      headers: { authorization: `Bearer ${agent.token}`, "content-type": "application/json" },
      body: JSON.stringify({ edits: [{ find: "words here", replace: "phrases here" }, { find: "no such text", replace: "x" }] }),
    });
    const body = await res.json();
    expect(res.status).toBe(207);
    expect(body.not_found).toEqual(["no such text"]);

    await until(() => listSuggestions(a.state.doc).length === 1, "the suggestion to arrive");
    const [s] = listSuggestions(a.state.doc);
    expect(s).toMatchObject({ authorId: agent.id, deleted: "words", inserted: "phrases" });

    // The agent cannot edit directly, nor sign a suggestion with someone else's name.
    const ws = new WebSocket(`${BASE!.replace(/^http/, "ws")}/api/ws`, { headers: { authorization: `Bearer ${agent.token}` } });
    const reply = await new Promise<any>((resolve) => {
      ws.on("open", () => ws.send(JSON.stringify({ type: "join", document_id: documentId })));
      ws.on("message", (d) => {
        const msg = JSON.parse(d.toString());
        if (msg.type === "init") ws.send(JSON.stringify({ type: "steps", version: msg.version, steps: [], client_id: "x" }));
        if (msg.type === "error") resolve(msg);
      });
    });
    expect(reply.message).toMatch(/steps|agents/);
    ws.close();

    // A person accepts it; the text now reads as the agent proposed.
    const accepted = resolveSuggestions(a.state.doc, "accept");
    const tr = a.state.tr;
    for (const step of accepted.steps) tr.step(step);
    a.apply(tr);
    await until(() => !a.pending, "acceptance to be confirmed");
    expect(findSuggestionRanges(a.state.doc)).toHaveLength(0);
    expect(a.state.doc.textContent).toContain("CommeZZnted phrases here");
    a.close();
  });

  it("names, compares and restores versions without cutting history", async () => {
    const before = await alice.api("GET", `/api/documents/${documentId}/versions`);
    await alice.api("POST", `/api/documents/${documentId}/versions`, { name: "Before restore" }, 201);
    await alice.api("POST", `/api/documents/${documentId}/restore`, { version: 0 });
    const after = await alice.api("GET", `/api/documents/${documentId}/versions`);
    expect(after.current).toBe(before.current + 1);
    expect(after.named[0]).toMatchObject({ name: "Before restore", version: before.current });

    const a = new Editor(alice, documentId);
    await a.opened();
    expect(a.state.doc.eq(createEmptyDoc("E2E plan"))).toBe(true);
    a.close();

    const markdown = await (await alice.fetch(`${BASE}/api/documents/${documentId}/export.md`)).text();
    expect(markdown).toBe("# E2E plan\n\n\n");
  });
});
