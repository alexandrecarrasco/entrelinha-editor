import { createKit, resolveSuggestions, suggestSteps } from "@entrelinha/schema";

const kit = createKit();
const { schema } = kit;
const createEmptyDoc = (title: string) => kit.createEmptyDoc(title);
import fc from "fast-check";
import { collab, getVersion, receiveTransaction, sendableSteps } from "prosemirror-collab";
import { EditorState, TextSelection } from "prosemirror-state";
import { Fragment, Slice } from "prosemirror-model";
import { ReplaceStep, Step, Transform } from "prosemirror-transform";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Authority, type StepRecord } from "./authority.js";
import { createDocument, createTestDatabase, createUser, databaseUrl } from "./test-db.js";

/** An editor that only talks to an Authority, as the WebSocket layer would on its behalf. */
class Client {
  state: EditorState;
  constructor(
    readonly name: string,
    doc = createEmptyDoc("Test"),
    version = 0,
  ) {
    this.state = EditorState.create({ doc, plugins: [collab({ version, clientID: name })] });
  }
  type(text: string, at: number) {
    const size = this.state.doc.content.size;
    // Somewhere inside the body (after the title), clamped to a valid text position.
    const pos = Math.min(Math.max(this.state.doc.firstChild!.nodeSize + 1, at), size - 1);
    const sel = TextSelection.near(this.state.doc.resolve(pos));
    this.state = this.state.apply(this.state.tr.setSelection(sel).insertText(text));
  }
  deleteSome(at: number, len: number) {
    const start = this.state.doc.firstChild!.nodeSize + 1;
    const end = this.state.doc.content.size - 1;
    if (end <= start) return;
    const from = start + (at % (end - start));
    const tr = this.state.tr.delete(from, Math.min(end, from + len));
    if (tr.doc.check() === undefined) this.state = this.state.apply(tr);
  }
  receive(records: StepRecord[]) {
    const startVersion = records[0]!.version - 1;
    const mine = getVersion(this.state);
    const fresh = records.slice(mine - startVersion);
    if (fresh.length === 0) return;
    this.state = this.state.apply(
      receiveTransaction(
        this.state,
        fresh.map((r) => Step.fromJSON(schema, r.step)),
        fresh.map((r) => r.clientId),
      ),
    );
  }
}

describe.skipIf(!databaseUrl)("Authority", () => {
  let db: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: string;
  let viewer: string;
  let commenter: string;

  beforeAll(async () => {
    db = await createTestDatabase();
    owner = await createUser(db.pool, "owner");
    viewer = await createUser(db.pool, "viewer");
    commenter = await createUser(db.pool, "commenter");
  });
  afterAll(async () => db?.drop());

  async function sync(authority: Authority, documentId: string, clients: Client[], actor: string) {
    // Deliver until every client has sent everything and seen everything.
    for (let round = 0; round < 50; round++) {
      let pending = false;
      for (const c of clients) {
        const sendable = sendableSteps(c.state);
        if (!sendable) continue;
        pending = true;
        await authority.submit(
          documentId,
          { id: actor, role: "editor" },
          sendable.version,
          sendable.steps.map((s) => s.toJSON()),
          String(sendable.clientID),
        );
      }
      for (const c of clients) {
        const missed = await authority.stepsSince(documentId, getVersion(c.state));
        if (missed.length) c.receive(missed);
      }
      if (!pending) return;
    }
    throw new Error("did not settle");
  }

  it("makes concurrent editors converge, and a new server instance loads the same document", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            client: fc.nat(2),
            kind: fc.constantFrom("type", "delete", "sync"),
            at: fc.nat(60),
            text: fc.string({ minLength: 1, maxLength: 3, unit: fc.constantFrom("a", "b", " ") }),
          }),
          { minLength: 1, maxLength: 30 },
        ),
        async (actions) => {
          const documentId = await createDocument(db.pool, owner);
          const authority = new Authority(db.pool, kit, { snapshotEvery: 7 });
          const clients = [new Client("a"), new Client("b"), new Client("c")];
          for (const action of actions) {
            const c = clients[action.client]!;
            if (action.kind === "type") c.type(action.text, action.at);
            else if (action.kind === "delete") c.deleteSome(action.at, action.text.length);
            else await sync(authority, documentId, [c], owner);
          }
          await sync(authority, documentId, clients, owner);

          const server = await authority.current(documentId);
          for (const c of clients) {
            expect(c.state.doc.eq(server.doc)).toBe(true);
            expect(getVersion(c.state)).toBe(server.version);
          }
          // Restart: a fresh instance reads snapshots + steps and gets the same document.
          const fresh = await new Authority(db.pool, kit).current(documentId);
          expect(fresh.version).toBe(server.version);
          expect(fresh.doc.eq(server.doc)).toBe(true);
        },
      ),
      { numRuns: 25 },
    );
  }, 60_000);

  it("rejects steps made against an old version", async () => {
    const documentId = await createDocument(db.pool, owner);
    const authority = new Authority(db.pool, kit);
    const a = new Client("a");
    const b = new Client("b");
    a.type("first", 0);
    b.type("second", 0);
    const sa = sendableSteps(a.state)!;
    const sb = sendableSteps(b.state)!;
    expect(await authority.submit(documentId, { id: owner, role: "owner" }, 0, sa.steps.map((s) => s.toJSON()), "a")).toEqual({
      ok: true,
      version: 1,
    });
    expect(await authority.submit(documentId, { id: owner, role: "owner" }, 0, sb.steps.map((s) => s.toJSON()), "b")).toEqual({
      ok: false,
      reason: "version",
      version: 1,
    });
  });

  it("lets only one of two server instances win a version", async () => {
    const documentId = await createDocument(db.pool, owner);
    const one = new Authority(db.pool, kit);
    const two = new Authority(db.pool, kit);
    await one.current(documentId);
    await two.current(documentId);
    const a = new Client("a");
    const b = new Client("b");
    a.type("from one", 0);
    b.type("from two", 0);
    const results = await Promise.all([
      one.submit(documentId, { id: owner, role: "owner" }, 0, sendableSteps(a.state)!.steps.map((s) => s.toJSON()), "a"),
      two.submit(documentId, { id: owner, role: "owner" }, 0, sendableSteps(b.state)!.steps.map((s) => s.toJSON()), "b"),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.reason === "version")).toHaveLength(1);
    // The loser caught up with the winner's step.
    const [x, y] = [await one.current(documentId), await two.current(documentId)];
    expect(x.version).toBe(1);
    expect(y.version).toBe(1);
    expect(x.doc.eq(y.doc)).toBe(true);
  });

  it("refuses invalid steps and steps the role does not allow", async () => {
    const documentId = await createDocument(db.pool, owner);
    const authority = new Authority(db.pool, kit);
    const c = new Client("c");
    c.type("hello", 0);
    const steps = sendableSteps(c.state)!.steps.map((s) => s.toJSON());

    expect(await authority.submit(documentId, { id: viewer, role: "viewer" }, 0, steps, "c")).toMatchObject({
      ok: false,
      reason: "forbidden",
    });
    expect(await authority.submit(documentId, { id: commenter, role: "commenter" }, 0, steps, "c")).toMatchObject({
      ok: false,
      reason: "forbidden",
    });
    // A step that would put a second title in the document.
    const bad = [{ stepType: "replace", from: 0, to: 0, slice: { content: [{ type: "title" }] } }];
    expect(await authority.submit(documentId, { id: owner, role: "owner" }, 0, bad, "c")).toMatchObject({
      ok: false,
      reason: "invalid",
    });
    expect(await authority.submit(documentId, { id: owner, role: "owner" }, 0, [{ nonsense: true }], "c")).toMatchObject({
      ok: false,
      reason: "invalid",
    });
    const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM steps WHERE document_id = $1", [documentId]);
    expect(rows[0].n).toBe(0);
  });

  it("lets a restore or an undo bring back someone else's suggestion, but not invent one", async () => {
    const documentId = await createDocument(db.pool, owner);
    const authority = new Authority(db.pool, kit);
    const json = (steps: readonly Step[]) => steps.map((s) => s.toJSON());

    // The commenter's account suggests a word (as an editor would), then the owner accepts it.
    const start = (await authority.current(documentId)).doc;
    const typing = new Transform(start).insert(start.content.size - 1, schema.text("draft")).steps;
    const suggested = suggestSteps(start, typing, { authorId: commenter })!.transform.steps;
    expect(await authority.submit(documentId, { id: commenter, role: "editor" }, 0, json(suggested), "c")).toMatchObject({ ok: true });
    const { doc: withSuggestion, version: suggestedAt } = await authority.current(documentId);
    const accept = resolveSuggestions(withSuggestion, "accept").steps;
    const accepted = await authority.submit(documentId, { id: owner, role: "owner" }, suggestedAt, json(accept), "o");
    expect(accepted).toMatchObject({ ok: true });

    // Restoring the version that had the suggestion: allowed.
    const restore = await authority.submitServer(documentId, { id: owner, role: "owner" }, (doc) => [
      new ReplaceStep(0, doc.content.size, new Slice(Fragment.from(withSuggestion.content), 0, 0)),
    ]);
    expect(restore).toMatchObject({ ok: true });
    expect((await authority.current(documentId)).doc.eq(withSuggestion)).toBe(true);

    // A new suggestion signed with the commenter's name: still refused.
    const now = (await authority.current(documentId)).doc;
    const forged = suggestSteps(now, new Transform(now).insert(1, schema.text("x")).steps, {
      authorId: commenter,
    })!.transform.steps;
    const version = (await authority.current(documentId)).version;
    expect(await authority.submit(documentId, { id: owner, role: "owner" }, version, json(forged), "o")).toMatchObject({
      ok: false,
      reason: "forbidden",
    });
  });

  it("lets an undo bring a suggestion back as it read, and nothing more", async () => {
    const documentId = await createDocument(db.pool, owner);
    const authority = new Authority(db.pool, kit);
    const json = (steps: readonly Step[]) => steps.map((s) => s.toJSON());
    const asOwner = async (steps: readonly Step[]) =>
      authority.submit(documentId, { id: owner, role: "owner" }, (await authority.current(documentId)).version, json(steps), "o");

    // Someone else suggests "draft"; the owner cuts "ra" out of it, then accepts what is left.
    const start = (await authority.current(documentId)).doc;
    const typing = new Transform(start).insert(start.content.size - 1, schema.text("draft")).steps;
    const suggested = suggestSteps(start, typing, { authorId: commenter })!.transform.steps;
    expect(await authority.submit(documentId, { id: commenter, role: "editor" }, 0, json(suggested), "c")).toMatchObject({ ok: true });
    const whole = (await authority.current(documentId)).doc;
    const at = whole.content.size - 1 - "draft".length;
    const mark = whole.nodeAt(at)!.marks[0]!;
    expect(await asOwner(new Transform(whole).delete(at + 1, at + 3).steps)).toMatchObject({ ok: true });
    const cut = (await authority.current(documentId)).doc;
    expect(await asOwner(resolveSuggestions(cut, "accept").steps)).toMatchObject({ ok: true });
    const accepted = (await authority.current(documentId)).doc;

    // New words under the same suggestion: refused, though the suggestion did exist.
    const title = new Transform(accepted).addMark(1, 5, mark).steps;
    expect(await asOwner(title)).toMatchObject({ ok: false, reason: "forbidden" });
    const more = new Transform(accepted).insert(at, schema.text("drafty", [mark])).steps;
    expect(await asOwner(more)).toMatchObject({ ok: false, reason: "forbidden" });

    // Undoing the accept ("dft"), then undoing the cut ("draft"): both as it read before.
    expect(await asOwner(new Transform(accepted).addMark(at, at + 3, mark).steps)).toMatchObject({ ok: true });
    const back = (await authority.current(documentId)).doc;
    expect(await asOwner(new Transform(back).insert(at + 1, schema.text("ra", [mark])).steps)).toMatchObject({ ok: true });
    expect((await authority.current(documentId)).doc.eq(whole)).toBe(true);
  });

  it("thins out old snapshots but can still rebuild every version", async () => {
    const documentId = await createDocument(db.pool, owner);
    const authority = new Authority(db.pool, kit, { snapshotEvery: 2, snapshotSpacing: 10 });
    const c = new Client("c");
    const docs = [c.state.doc];
    for (let i = 0; i < 45; i++) {
      c.type("x", 1000);
      await sync(authority, documentId, [c], owner);
      docs.push(c.state.doc);
    }
    await authority.flush(documentId);
    const { rows } = await db.pool.query<{ version: number }>(
      "SELECT version FROM snapshots WHERE document_id = $1 ORDER BY version",
      [documentId],
    );
    const versions = rows.map((r) => r.version);
    const current = (await authority.current(documentId)).version;
    // One per ten versions further back than the last ten, every one of the recent ones.
    expect(versions.filter((v) => v < current - 10)).toEqual([0, 10, 20, 30]);
    expect(versions.filter((v) => v >= current - 10).length).toBeGreaterThan(3);
    for (let v = 0; v <= current; v++) expect((await authority.docAt(documentId, v)).eq(docs[v]!)).toBe(true);
  });

  it("keeps in memory only the documents someone has open", async () => {
    const authority = new Authority(db.pool, kit);
    const viaApi = await createDocument(db.pool, owner);
    const viaSocket = await createDocument(db.pool, owner);
    await authority.current(viaApi);
    authority.retain(viaSocket);
    await authority.current(viaSocket);
    await authority.submitServer(viaApi, { id: owner, role: "owner" }, () => null);
    await authority.current(viaApi); // runs after the queued drops
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(authority.loadedCount).toBe(1);
    await authority.release(viaSocket);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(authority.loadedCount).toBe(0);
  });

  it("stamps each stored step with the user, and rebuilds any past version", async () => {
    const documentId = await createDocument(db.pool, owner);
    const authority = new Authority(db.pool, kit, { snapshotEvery: 2 });
    const c = new Client("c");
    const docs = [c.state.doc];
    for (const word of ["one ", "two ", "three ", "four "]) {
      c.type(word, 1000);
      await sync(authority, documentId, [c], owner);
      docs.push(c.state.doc);
    }
    const { rows } = await db.pool.query("SELECT DISTINCT user_id FROM steps WHERE document_id = $1", [documentId]);
    expect(rows).toEqual([{ user_id: owner }]);
    const current = await authority.current(documentId);
    for (let v = 0; v <= current.version; v++) {
      const at = await authority.docAt(documentId, v);
      expect(docs.some((d) => d.eq(at))).toBe(true);
    }
    expect((await authority.docAt(documentId, current.version)).eq(current.doc)).toBe(true);
  });
});
