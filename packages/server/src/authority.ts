import {
  checkDocument,
  checkStepsAllowed,
  documentTitle,
  foreignSuggestionIds,
  hasStorableText,
  isStorable,
  NOT_YOUR_SUGGESTION,
  suggestionRuns,
  type Kit,
  type Role,
} from "@entrelinha/schema";
import type { Node as PMNode } from "prosemirror-model";
import { ReplaceAroundStep, ReplaceStep, Step } from "prosemirror-transform";
import { isUniqueViolation, transaction, type Pool } from "./db.js";

/** One committed step, as stored and as broadcast. */
export interface StepRecord {
  version: number;
  step: unknown;
  clientId: string;
  userId: string;
}

export interface Actor {
  id: string;
  role: Role;
}

export type SubmitResult =
  | { ok: true; version: number }
  | { ok: false; reason: "version"; version: number }
  | { ok: false; reason: "invalid" | "forbidden"; message: string };

export class NotFoundError extends Error {}

interface LoadedDocument {
  id: string;
  doc: PMNode;
  version: number;
  snapshotVersion: number;
}

export interface AuthorityOptions {
  /** Write a snapshot after this many steps since the last one. */
  snapshotEvery?: number;
  /** Older than this many versions, keep one snapshot per this many versions. */
  snapshotSpacing?: number;
  /** Called after steps are committed (here or, via catchUp, by another instance). */
  onCommitted?: (documentId: string, records: StepRecord[]) => void;
  /** Called after steps are committed here, inside the transaction, to tell other instances. */
  notify?: boolean;
}

/**
 * The authority decides the order of every document's steps.
 *
 * Steps for one document are handled one batch at a time (a per-document queue). A batch is
 * accepted only if it was made against the current version, every step applies under the
 * installation's kit (the same one the editor uses), and the user's role allows it. Accepted steps are written to the database
 * before anyone is told; the (document_id, version) primary key is the last line of defence
 * if another server instance got there first.
 */
export class Authority {
  private readonly docs = new Map<string, Promise<LoadedDocument>>();
  /** Documents someone has open over a WebSocket: kept in memory until the last one leaves. */
  private readonly open = new Set<string>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly snapshotEvery: number;
  private readonly snapshotSpacing: number;

  constructor(
    private readonly pool: Pool,
    /** The document model: core plus this installation's extensions. */
    readonly kit: Kit,
    private readonly options: AuthorityOptions = {},
  ) {
    this.snapshotEvery = options.snapshotEvery ?? 50;
    this.snapshotSpacing = options.snapshotSpacing ?? 1000;
  }

  /** The current document and version. */
  async current(documentId: string): Promise<{ doc: PMNode; version: number }> {
    try {
      const loaded = await this.load(documentId);
      return { doc: loaded.doc, version: loaded.version };
    } finally {
      this.dropIfClosed(documentId);
    }
  }

  /** Keeps a document in memory while it is open (the hub calls this when a room opens). */
  retain(documentId: string): void {
    this.open.add(documentId);
  }

  /** The last person closed the document: snapshot it if needed, then let it go. */
  async release(documentId: string): Promise<void> {
    this.open.delete(documentId);
    await this.flush(documentId);
    this.dropIfClosed(documentId);
  }

  /**
   * Forgets a document no one has open, once whatever is queued for it has run. Requests
   * through the API (export, an agent's suggestions) load documents too; without this they
   * would stay in memory until the server restarts.
   */
  private dropIfClosed(documentId: string): void {
    if (this.open.has(documentId)) return;
    void this.exclusive(documentId, async () => {
      if (!this.open.has(documentId)) this.docs.delete(documentId);
    });
  }

  /** How many documents are held in memory (for tests). */
  get loadedCount(): number {
    return this.docs.size;
  }

  /** Steps committed after `version`, from the database. */
  async stepsSince(documentId: string, version: number): Promise<StepRecord[]> {
    const { rows } = await this.pool.query<{ version: number; step: unknown; client_id: string; user_id: string }>(
      "SELECT version, step, client_id, user_id FROM steps WHERE document_id = $1 AND version > $2 ORDER BY version",
      [documentId, version],
    );
    return rows.map((r) => ({ version: r.version, step: r.step, clientId: r.client_id, userId: r.user_id }));
  }

  /** Steps sent by a client, made against `baseVersion`. */
  submit(documentId: string, actor: Actor, baseVersion: number, stepsJSON: unknown[], clientId: string): Promise<SubmitResult> {
    return this.exclusive(documentId, async () => {
      const loaded = await this.load(documentId);
      if (baseVersion !== loaded.version) {
        return { ok: false, reason: "version", version: loaded.version };
      }
      let steps: Step[];
      try {
        steps = stepsJSON.map((json) => Step.fromJSON(this.kit.schema, json));
      } catch (error) {
        return { ok: false, reason: "invalid", message: `unreadable step: ${(error as Error).message}` };
      }
      return this.commit(loaded, actor, steps, clientId);
    });
  }

  /**
   * Steps made by the server on someone's behalf (restoring a version, an AI agent's
   * suggestion). `build` runs against the current document, inside the queue, so its steps
   * always apply. Returning null means there is nothing to do.
   *
   * `trusted` skips the check of who may write what: only for steps the server made from
   * the document's own history (restoring a version), after the caller checked the role.
   */
  submitServer(
    documentId: string,
    actor: Actor,
    build: (doc: PMNode) => Step[] | null,
    options: { trusted?: boolean } = {},
  ): Promise<SubmitResult> {
    return this.exclusive(documentId, async (): Promise<SubmitResult> => {
      const loaded = await this.load(documentId);
      const steps = build(loaded.doc);
      if (!steps || steps.length === 0) return { ok: true, version: loaded.version };
      return this.commit(loaded, actor, steps, "server", options.trusted);
    }).finally(() => this.dropIfClosed(documentId));
  }

  /** Rebuilds the document as it was at `version`: nearest snapshot, then the steps after it. */
  async docAt(documentId: string, version: number): Promise<PMNode> {
    const { rows: snaps } = await this.pool.query<{ version: number; doc: unknown }>(
      "SELECT version, doc FROM snapshots WHERE document_id = $1 AND version <= $2 ORDER BY version DESC LIMIT 1",
      [documentId, version],
    );
    const snap = snaps[0];
    if (!snap) throw new NotFoundError(`no snapshot for document ${documentId} at or before ${version}`);
    const { rows } = await this.pool.query<{ version: number; step: unknown }>(
      "SELECT version, step FROM steps WHERE document_id = $1 AND version > $2 AND version <= $3 ORDER BY version",
      [documentId, snap.version, version],
    );
    if (snap.version + rows.length !== version) throw new NotFoundError(`document ${documentId} has no version ${version}`);
    return applyStored(this.kit.docFromJSON(snap.doc), rows);
  }

  /** Picks up steps another instance committed (called on a database notification). */
  catchUp(documentId: string): Promise<void> {
    if (!this.docs.has(documentId)) return Promise.resolve();
    return this.exclusive(documentId, async () => {
      const loaded = await this.load(documentId);
      const records = await this.stepsSince(documentId, loaded.version);
      if (records.length === 0) return;
      loaded.doc = applyStored(loaded.doc, records);
      loaded.version += records.length;
      this.options.onCommitted?.(documentId, records);
    });
  }

  /** Forgets a document held in memory (no one has it open). */
  evict(documentId: string): void {
    this.docs.delete(documentId);
  }

  private async commit(loaded: LoadedDocument, actor: Actor, steps: Step[], clientId: string, trusted = false): Promise<SubmitResult> {
    let forbidden = trusted ? null : checkStepsAllowed(loaded.doc, steps, actor);
    if (forbidden === NOT_YOUR_SUGGESTION) {
      // Undoing an accept, a reject or a deletion brings back a suggestion as it read
      // earlier. That is allowed: its author wrote it. The history says what it read.
      const past = await this.pastSuggestions(loaded, foreignSuggestionIds(steps, actor.id));
      forbidden = checkStepsAllowed(loaded.doc, steps, actor, past);
    }
    if (forbidden) return { ok: false, reason: "forbidden", message: forbidden };

    let doc = loaded.doc;
    for (const step of steps) {
      const result = step.apply(doc);
      if (result.failed || !result.doc) {
        return { ok: false, reason: "invalid", message: `step does not apply: ${result.failed}` };
      }
      doc = result.doc;
    }
    try {
      checkDocument(doc);
    } catch (error) {
      return { ok: false, reason: "invalid", message: (error as Error).message };
    }

    const records: StepRecord[] = steps.map((step, i) => ({
      version: loaded.version + i + 1,
      step: step.toJSON(),
      clientId,
      userId: actor.id,
    }));
    const newVersion = loaded.version + steps.length;
    // Refuse what the database would fail on, or the editor would send it again for ever.
    // A document that already holds such text may still be edited, so it can be repaired.
    if (!isStorable(records.map((r) => r.step)) || (!hasStorableText(doc) && hasStorableText(loaded.doc))) {
      return { ok: false, reason: "invalid", message: "the text has a character that cannot be stored" };
    }

    try {
      await transaction(this.pool, async (client) => {
        await client.query(
          `INSERT INTO steps (document_id, version, step, user_id, client_id)
           SELECT $1, v, s, $4, $5 FROM unnest($2::int[], $3::jsonb[]) AS t(v, s)`,
          [loaded.id, records.map((r) => r.version), records.map((r) => JSON.stringify(r.step)), actor.id, clientId],
        );
        await client.query("UPDATE documents SET title = $2, updated_at = now() WHERE id = $1", [
          loaded.id,
          documentTitle(doc),
        ]);
        if (this.options.notify) {
          await client.query("SELECT pg_notify('entrelinha_events', $1)", [
            JSON.stringify({ kind: "steps", documentId: loaded.id, version: newVersion }),
          ]);
        }
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Another instance wrote this version first. Take its steps; the client will rebase.
      const missed = await this.stepsSince(loaded.id, loaded.version);
      loaded.doc = applyStored(loaded.doc, missed);
      loaded.version += missed.length;
      this.options.onCommitted?.(loaded.id, missed);
      return { ok: false, reason: "version", version: loaded.version };
    }

    loaded.doc = doc;
    loaded.version = newVersion;
    this.options.onCommitted?.(loaded.id, records);
    if (newVersion - loaded.snapshotVersion >= this.snapshotEvery) {
      void this.snapshot(loaded);
    }
    return { ok: true, version: newVersion };
  }

  /**
   * What the suggestions `ids` have read over the document's history, by suggestion key:
   * the document is replayed from just before they first appear, and their text is noted
   * after every step that changes it.
   */
  private async pastSuggestions(loaded: LoadedDocument, ids: string[]): Promise<Map<string, Set<string>>> {
    const past = new Map<string, Set<string>>();
    if (ids.length === 0) return past;
    const wanted = new Set(ids);
    const note = (doc: PMNode) => {
      for (const [key, runs] of suggestionRuns(doc)) {
        if (!wanted.has((JSON.parse(key) as [string, string, string])[1])) continue;
        let texts = past.get(key);
        if (!texts) past.set(key, (texts = new Set()));
        for (const run of runs) texts.add(run.text);
      }
    };
    const carries = (doc: PMNode, from: number, to: number) => {
      let found = false;
      doc.nodesBetween(from, to, (node) => {
        if (node.marks.some((m) => wanted.has(m.attrs.suggestion_id as string))) found = true;
        return !found;
      });
      return found;
    };

    const { rows: first } = await this.pool.query<{ version: number | null }>(
      `SELECT min(version) AS version FROM steps
        WHERE document_id = $1 AND jsonb_path_exists(step, 'lax $.** ? (@.suggestion_id == $ids[*])', jsonb_build_object('ids', $2::jsonb))`,
      [loaded.id, JSON.stringify(ids)],
    );
    let start = Math.max(0, (first[0]?.version ?? 1) - 1);
    let doc = await this.docAt(loaded.id, start);
    // Already there before the first step that names it: it came with an earlier snapshot.
    if (start > 0 && carries(doc, 0, doc.content.size)) {
      start = 0;
      doc = await this.docAt(loaded.id, 0);
    }
    note(doc);

    const { rows } = await this.pool.query<{ step: unknown }>(
      "SELECT step FROM steps WHERE document_id = $1 AND version > $2 AND version <= $3 ORDER BY version",
      [loaded.id, start, loaded.version],
    );
    for (const row of rows) {
      const step = Step.fromJSON(this.kit.schema, row.step);
      const text = JSON.stringify(row.step);
      const changes =
        ids.some((id) => text.includes(JSON.stringify(id))) ||
        ((step instanceof ReplaceStep || step instanceof ReplaceAroundStep) && carries(doc, step.from, step.to));
      const result = step.apply(doc);
      if (!result.doc) throw new Error(`stored step no longer applies: ${result.failed}`);
      doc = result.doc;
      if (changes) note(doc);
    }
    return past;
  }

  /**
   * Writes the in-memory document as a snapshot, then thins out old ones: beyond the last
   * `snapshotSpacing` versions, one per `snapshotSpacing` versions is enough to rebuild any
   * past version quickly. Version 0 always stays. Failures only cost load time later.
   */
  async snapshot(loaded: LoadedDocument): Promise<void> {
    const { version, doc } = loaded;
    loaded.snapshotVersion = version;
    try {
      await this.pool.query("INSERT INTO snapshots (document_id, version, doc) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [
        loaded.id,
        version,
        JSON.stringify(doc.toJSON()),
      ]);
      await this.pool.query(
        `DELETE FROM snapshots s
          WHERE s.document_id = $1 AND s.version > 0 AND s.version < $2::int - $3::int
            AND EXISTS (SELECT 1 FROM snapshots o
                         WHERE o.document_id = s.document_id AND o.version < s.version AND o.version / $3::int = s.version / $3::int)`,
        [loaded.id, version, this.snapshotSpacing],
      );
    } catch (error) {
      console.error("snapshot failed:", error);
    }
  }

  /** Snapshots a document now if it has unsnapshotted steps (used when its last client leaves). */
  async flush(documentId: string): Promise<void> {
    const entry = this.docs.get(documentId);
    if (!entry) return;
    const loaded = await entry;
    if (loaded.version > loaded.snapshotVersion) await this.snapshot(loaded);
  }

  private load(documentId: string): Promise<LoadedDocument> {
    let entry = this.docs.get(documentId);
    if (!entry) {
      entry = this.loadFromDatabase(documentId);
      this.docs.set(documentId, entry);
      entry.catch(() => this.docs.delete(documentId));
    }
    return entry;
  }

  private async loadFromDatabase(documentId: string): Promise<LoadedDocument> {
    const { rows: snaps } = await this.pool.query<{ version: number; doc: unknown }>(
      "SELECT version, doc FROM snapshots WHERE document_id = $1 ORDER BY version DESC LIMIT 1",
      [documentId],
    );
    const snap = snaps[0];
    if (!snap) throw new NotFoundError(`document ${documentId} not found`);
    const records = await this.stepsSince(documentId, snap.version);
    return {
      id: documentId,
      doc: applyStored(this.kit.docFromJSON(snap.doc), records),
      version: snap.version + records.length,
      snapshotVersion: snap.version,
    };
  }

  /** Runs `fn` after every earlier task for the same document has finished. */
  private exclusive<T>(documentId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(documentId) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.catch(() => {});
    this.queues.set(documentId, tail);
    void tail.then(() => {
      if (this.queues.get(documentId) === tail) this.queues.delete(documentId);
    });
    return run;
  }
}

function applyStored(doc: PMNode, records: Array<{ step: unknown }>): PMNode {
  for (const record of records) {
    const result = Step.fromJSON(doc.type.schema, record.step).apply(doc);
    if (!result.doc) throw new Error(`stored step no longer applies: ${result.failed}`);
    doc = result.doc;
  }
  return doc;
}
