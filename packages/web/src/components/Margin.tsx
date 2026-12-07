import { useEditorEffect, useEditorEventCallback, useEditorState } from "@handlewithcare/react-prosemirror";
import { listSuggestions, newUuid, resolveSuggestions } from "@entrelinha/schema";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { api, type Thread } from "../api.js";
import { DIRECT } from "../collab/useCollabDocument.js";
import { activeThreadKey, pendingCommentKey, threadRanges } from "../editor/plugins.js";

export interface PendingComment {
  from: number;
  to: number;
}

interface Props {
  documentId: string;
  threads: Thread[];
  canComment: boolean;
  canResolveSuggestions: boolean;
  nameOf: (userId: string) => string;
  pending: PendingComment | null;
  onPendingDone: () => void;
  onThreadsChanged: () => void;
  showResolved: boolean;
}

type Item =
  | { kind: "pending"; key: string; from: number }
  | { kind: "thread"; key: string; from: number; thread: Thread; anchored: boolean }
  | { kind: "suggestion"; key: string; from: number; id: string; authorId: string; inserted: string; deleted: string };

/**
 * The right-hand margin: comment threads and suggestions, each placed level with the text
 * it belongs to, pushed down when they would overlap.
 */
export function Margin(props: Props) {
  const state = useEditorState();
  const container = useRef<HTMLDivElement>(null);
  const [anchors, setAnchors] = useState<Record<string, number>>({});

  const items: Item[] = [];
  if (state) {
    const pendingRange = props.pending ? pendingCommentKey.getState(state) : null;
    if (props.pending) items.push({ kind: "pending", key: "pending", from: pendingRange?.from ?? props.pending.from });
    const ranges = threadRanges(state);
    for (const thread of props.threads) {
      const range = ranges.find((r) => r.threadId === thread.id);
      if (thread.resolved_at && !props.showResolved) continue;
      if (!range && !thread.resolved_at) continue; // its text was deleted
      items.push({ kind: "thread", key: thread.id, from: range?.from ?? Number.MAX_SAFE_INTEGER, thread, anchored: Boolean(range) });
    }
    for (const s of listSuggestions(state.doc)) {
      items.push({ kind: "suggestion", key: `s-${s.id}`, from: s.from, id: s.id, authorId: s.authorId, inserted: s.inserted, deleted: s.deleted });
    }
    items.sort((a, b) => a.from - b.from);
  }

  // Where each item would like to sit: level with the start of its text.
  useEditorEffect(
    (view) => {
      if (!view || !container.current) return;
      const top = container.current.getBoundingClientRect().top;
      const next: Record<string, number> = {};
      for (const item of items) {
        if (item.from > view.state.doc.content.size) continue;
        try {
          next[item.key] = view.coordsAtPos(item.from).top - top;
        } catch {
          // Position not rendered; leave it to the stacking.
        }
      }
      setAnchors((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    },
    [state, props.threads, props.pending, props.showResolved],
  );

  // Stack the cards: each at its anchor, or just below the previous one. Cards change height
  // on their own (a reply arrives, a form opens), so stack again whenever one resizes.
  const anchorsRef = useRef(anchors);
  anchorsRef.current = anchors;
  const relayout = useCallback(() => {
    const el = container.current;
    if (!el) return;
    let bottom = 0;
    for (const child of Array.from(el.children) as HTMLElement[]) {
      const want = anchorsRef.current[child.dataset.key ?? ""] ?? bottom;
      const top = Math.max(want, bottom);
      child.style.top = `${top}px`;
      bottom = top + child.offsetHeight + 8;
    }
    el.style.minHeight = `${bottom}px`;
  }, []);
  useLayoutEffect(relayout);
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const observer = new ResizeObserver(() => relayout());
    const observeAll = () => {
      observer.disconnect();
      for (const child of Array.from(el.children)) observer.observe(child);
    };
    observeAll();
    const children = new MutationObserver(observeAll);
    children.observe(el, { childList: true });
    return () => {
      observer.disconnect();
      children.disconnect();
    };
  }, [relayout]);

  return (
    <div className="margin" ref={container} aria-label="Comments and suggestions">
      {items.map((item) =>
        item.kind === "pending" ? (
          <NewComment key={item.key} data-key={item.key} {...props} />
        ) : item.kind === "thread" ? (
          <ThreadCard key={item.key} data-key={item.key} thread={item.thread} anchored={item.anchored} {...props} />
        ) : (
          <SuggestionCard key={item.key} data-key={item.key} item={item} {...props} />
        ),
      )}
    </div>
  );
}

function NewComment(props: Props & { "data-key": string }) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  // Read where the commented text is now: others may have edited above it since.
  const currentRange = useEditorEventCallback((view) => (view ? pendingCommentKey.getState(view.state) : null));
  const addMark = useEditorEventCallback((view, threadId: string) => {
    const range = view && pendingCommentKey.getState(view.state);
    if (!view || !range) return false;
    const mark = view.state.schema.marks.comment!.create({ thread_id: threadId });
    view.dispatch(view.state.tr.addMark(range.from, range.to, mark).setMeta(DIRECT, true).setMeta(pendingCommentKey, null));
    return true;
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!props.pending || !body.trim()) return;
    if (!currentRange()) {
      alert("The text you were commenting on has been deleted.");
      props.onPendingDone();
      return;
    }
    setBusy(true);
    try {
      const id = newUuid();
      await api(`/api/documents/${props.documentId}/threads`, { method: "POST", json: { id, body } });
      if (!addMark(id)) alert("The text you were commenting on was deleted while you wrote; the comment has no place in the text.");
      props.onPendingDone();
      props.onThreadsChanged();
    } catch (error) {
      alert((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card thread new" data-key={props["data-key"]} onSubmit={submit}>
      <textarea autoFocus placeholder="Add a comment…" value={body} onChange={(e) => setBody(e.target.value)} rows={3} />
      <div className="actions">
        <button type="button" onClick={props.onPendingDone}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={busy || !body.trim()}>
          Comment
        </button>
      </div>
    </form>
  );
}

function ThreadCard(props: Props & { thread: Thread; anchored: boolean; "data-key": string }) {
  const { thread } = props;
  const state = useEditorState();
  const active = state ? activeThreadKey.getState(state) === thread.id : false;
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const setActive = useEditorEventCallback((view, id: string | null) => {
    if (view) view.dispatch(view.state.tr.setMeta(activeThreadKey, id));
  });

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!reply.trim()) return;
    setBusy(true);
    try {
      await api(`/api/threads/${thread.id}/comments`, { method: "POST", json: { body: reply } });
      setReply("");
      props.onThreadsChanged();
    } catch (error) {
      alert((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function resolve() {
    setBusy(true);
    try {
      await api(`/api/threads/${thread.id}/resolve`, { method: "POST" });
      setActive(null);
      props.onThreadsChanged();
    } catch (error) {
      alert((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className={`card thread${active ? " active" : ""}${thread.resolved_at ? " resolved" : ""}`}
      data-key={props["data-key"]}
      onMouseEnter={() => setActive(thread.id)}
      onFocus={() => setActive(thread.id)}
      aria-label="Comment thread"
    >
      {thread.comments.map((c) => (
        <div key={c.id} className="comment">
          <div className="meta">
            <strong>{props.nameOf(c.user_id)}</strong> <time dateTime={c.created_at}>{shortTime(c.created_at)}</time>
          </div>
          <p>{c.body}</p>
        </div>
      ))}
      {thread.resolved_at ? (
        <p className="meta">Resolved {shortTime(thread.resolved_at)}</p>
      ) : (
        props.canComment && (
          <form onSubmit={send}>
            <input placeholder="Reply…" value={reply} onChange={(e) => setReply(e.target.value)} />
            <div className="actions">
              <button type="button" onClick={resolve} disabled={busy || !props.anchored} title="Remove the highlight and close the thread">
                Resolve
              </button>
              {reply.trim() && (
                <button type="submit" className="primary" disabled={busy}>
                  Reply
                </button>
              )}
            </div>
          </form>
        )
      )}
    </section>
  );
}

function SuggestionCard(props: Props & { item: Extract<Item, { kind: "suggestion" }>; "data-key": string }) {
  const { item } = props;
  const run = useEditorEventCallback((view, action: "accept" | "reject") => {
    if (!view) return;
    const resolved = resolveSuggestions(view.state.doc, action, new Set([item.id]));
    const tr = view.state.tr.setMeta(DIRECT, true);
    for (const step of resolved.steps) tr.step(step);
    view.dispatch(tr);
  });
  return (
    <section className="card suggestion" data-key={props["data-key"]} aria-label="Suggestion">
      <div className="meta">
        <strong>{props.nameOf(item.authorId)}</strong> suggested
      </div>
      {item.deleted && (
        <p>
          Delete <del>{clip(item.deleted)}</del>
        </p>
      )}
      {item.inserted && (
        <p>
          {item.deleted ? "Insert " : "Add "}
          <ins>{clip(item.inserted)}</ins>
        </p>
      )}
      {props.canResolveSuggestions && (
        <div className="actions">
          <button type="button" onClick={() => run("reject")}>
            Reject
          </button>
          <button type="button" className="primary" onClick={() => run("accept")}>
            Accept
          </button>
        </div>
      )}
    </section>
  );
}

function clip(text: string) {
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

export function shortTime(iso: string) {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString();
}
