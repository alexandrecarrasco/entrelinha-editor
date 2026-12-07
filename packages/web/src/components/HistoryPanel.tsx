import { ChangeSet } from "prosemirror-changeset";
import type { Node as PMNode } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { Step, StepMap } from "prosemirror-transform";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, type NamedVersion } from "../api.js";
import { ask } from "../ask.js";
import { userColor } from "./colors.js";
import { kit } from "../extensions.js";
import { shortTime } from "./Margin.js";

interface Props {
  documentId: string;
  currentVersion: number;
  canEdit: boolean;
  canComment: boolean;
  nameOf: (userId: string) => string;
  onClose: () => void;
}

interface Comparison {
  from: number;
  to: number;
  before: PMNode;
  after: PMNode;
  changes: ChangeSet<string>["changes"];
  authors: string[];
}

/**
 * Version history: named versions, comparing any version with the current one (who changed
 * what, coloured by author), and restoring an old version as new steps.
 */
export function HistoryPanel(props: Props) {
  const [named, setNamed] = useState<NamedVersion[]>([]);
  const [name, setName] = useState("");
  const [compareFrom, setCompareFrom] = useState<number | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const res = await api<{ current: number; named: NamedVersion[] }>(`/api/documents/${props.documentId}/versions`);
    setNamed(res.named);
  }
  useEffect(() => {
    void load().catch((e: Error) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.documentId]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    await api(`/api/documents/${props.documentId}/versions`, { method: "POST", json: { name } });
    setName("");
    await load();
  }

  async function compare(from: number) {
    setBusy(true);
    setError(null);
    setCompareFrom(from);
    try {
      const res = await api<{ from: number; to: number; doc: unknown; steps: Array<{ step: unknown; user_id: string }> }>(
        `/api/documents/${props.documentId}/compare?from=${from}`,
      );
      const before = kit.docFromJSON(res.doc);
      let after = before;
      const maps: StepMap[] = [];
      for (const s of res.steps) {
        const step = Step.fromJSON(kit.schema, s.step);
        const result = step.apply(after);
        if (!result.doc) throw new Error("history could not be replayed");
        after = result.doc;
        maps.push(step.getMap());
      }
      const set = ChangeSet.create<string>(before).addSteps(
        after,
        maps,
        res.steps.map((s) => s.user_id),
      );
      const authors = [...new Set(res.steps.map((s) => s.user_id))];
      setComparison({ from: res.from, to: res.to, before, after, changes: set.changes, authors });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function restore(version: number) {
    const yes = await ask({
      title: `Restore version ${version}?`,
      body: "The document goes back to how it was then. This is added as a new change: nothing is erased, and you can restore the current version later.",
      confirm: "Restore",
    });
    if (!yes) return;
    setBusy(true);
    try {
      await api(`/api/documents/${props.documentId}/restore`, { method: "POST", json: { version } });
      setComparison(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="history">
      <div className="history-side">
        <header>
          <h2>History</h2>
          <button type="button" onClick={props.onClose} aria-label="Close history">
            ✕
          </button>
        </header>
        <p className="meta">Current version: {props.currentVersion}</p>
        {props.canComment && (
          <form onSubmit={save} className="row">
            <input placeholder="Name this version" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
            <button type="submit" disabled={!name.trim()}>
              Save
            </button>
          </form>
        )}
        <ul className="versions">
          {named.map((v) => (
            <li key={v.version} className={compareFrom === v.version ? "selected" : ""}>
              <button type="button" onClick={() => compare(v.version)} disabled={busy}>
                <strong>{v.name}</strong>
                <span className="meta">
                  v{v.version} · {props.nameOf(v.created_by)} · {shortTime(v.created_at)}
                </span>
              </button>
            </li>
          ))}
          <li className={compareFrom === 0 ? "selected" : ""}>
            <button type="button" onClick={() => compare(0)} disabled={busy}>
              <strong>Created</strong>
              <span className="meta">v0</span>
            </button>
          </li>
        </ul>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            const v = Number(new FormData(e.currentTarget).get("v"));
            if (Number.isInteger(v) && v >= 0 && v <= props.currentVersion) void compare(v);
          }}
        >
          <input name="v" type="number" min={0} max={props.currentVersion} placeholder="Any version number" />
          <button type="submit">Compare</button>
        </form>
        {error && <p className="error">{error}</p>}
      </div>
      <div className="history-main">
        {comparison ? (
          <>
            <div className="history-bar">
              <span>
                Changes from v{comparison.from} to v{comparison.to}
              </span>
              <span className="legend">
                {comparison.authors.map((a) => (
                  <span key={a} style={{ borderColor: userColor(a) }}>
                    {props.nameOf(a)}
                  </span>
                ))}
              </span>
              {props.canEdit && (
                <button type="button" onClick={() => restore(comparison.from)} disabled={busy}>
                  Restore v{comparison.from}
                </button>
              )}
            </div>
            <DiffView comparison={comparison} />
          </>
        ) : (
          <p className="empty">Pick a version to see what changed since then.</p>
        )}
      </div>
    </div>
  );
}

/** The newer document, read-only, with insertions highlighted and deletions shown struck out. */
function DiffView({ comparison }: { comparison: Comparison }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current) return;
    const { before, after, changes } = comparison;
    const decorations: Decoration[] = [];
    for (const change of changes) {
      let pos = change.fromB;
      for (const span of change.inserted) {
        const end = pos + span.length;
        decorations.push(
          Decoration.inline(pos, end, { class: "diff-ins", style: `border-bottom-color:${userColor(span.data)}` }),
        );
        pos = end;
      }
      let aPos = change.fromA;
      for (const span of change.deleted) {
        const text = before.textBetween(aPos, aPos + span.length, "¶ ", " ");
        aPos += span.length;
        if (!text.trim()) continue;
        decorations.push(
          Decoration.widget(change.fromB, () => {
            const del = document.createElement("del");
            del.className = "diff-del";
            del.style.color = userColor(span.data);
            del.textContent = text;
            return del;
          }, { side: -1 }),
        );
      }
    }
    const view = new EditorView(host.current, {
      state: EditorState.create({ doc: after }),
      editable: () => false,
      attributes: { class: "editor" },
      decorations: (state) => DecorationSet.create(state.doc, decorations),
    });
    return () => view.destroy();
  }, [comparison]);
  return <div className="diff ProseMirror-container" ref={host} />;
}
