import { ProseMirror, ProseMirrorDoc, useEditorEventCallback, useEditorState } from "@handlewithcare/react-prosemirror";
import { canEdit, findSuggestionRanges, resolveSuggestions } from "@entrelinha/schema";
import { getVersion } from "prosemirror-collab";
import { DOMSerializer } from "prosemirror-model";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type DocumentInfo, type Me, type Thread } from "../api.js";
import { DIRECT, duringReactWork, useCollabDocument } from "../collab/useCollabDocument.js";
import { HistoryPanel } from "../components/HistoryPanel.js";
import { Margin, type PendingComment } from "../components/Margin.js";
import { ShareDialog } from "../components/ShareDialog.js";
import { CommentOnlyToolbar, Toolbar } from "../components/Toolbar.js";
import { MessageSquarePlus } from "lucide-react";
import { EditableContext, nodeViewComponents } from "../editor/nodeViews.js";
import { threadAtSelection, activeThreadKey, pendingCommentKey } from "../editor/plugins.js";
import { navigate } from "../router.js";

export function DocumentPage({ documentId, me }: { documentId: string; me: Me }) {
  const doc = useCollabDocument(documentId, me.id);
  const [info, setInfo] = useState<DocumentInfo | null>(null);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<PendingComment | null>(null);
  const [panel, setPanel] = useState<"none" | "history" | "share">("none");
  const [showResolved, setShowResolved] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadInfo = useCallback(() => {
    api<DocumentInfo>(`/api/documents/${documentId}`).then(setInfo, (e: Error) => setLoadError(e.message));
  }, [documentId]);
  const loadThreads = useCallback(() => {
    api<Thread[]>(`/api/documents/${documentId}/threads`).then(setThreads, () => {});
  }, [documentId]);

  useEffect(loadInfo, [loadInfo, doc.role]);
  useEffect(loadThreads, [loadThreads, doc.threadsRevision]);

  // Names for everyone who appears: members, comment authors, suggestion authors.
  const authorIds = useMemo(() => {
    const ids = new Set<string>();
    for (const t of threads) for (const c of t.comments) ids.add(c.user_id);
    if (doc.state) for (const r of findSuggestionRanges(doc.state.doc)) ids.add(r.mark.attrs.author_id as string);
    return [...ids];
  }, [threads, doc.state]);
  useEffect(() => {
    const known = { ...names };
    for (const m of info?.members ?? []) known[m.id] = m.display_name;
    const missing = authorIds.filter((id) => !known[id]);
    if (missing.length === 0) {
      if (Object.keys(known).length !== Object.keys(names).length) setNames(known);
      return;
    }
    api<Array<{ id: string; display_name: string }>>(`/api/users?ids=${missing.join(",")}`).then((users) => {
      for (const u of users) known[u.id] = u.display_name;
      setNames(known);
    }, () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info, authorIds.join(",")]);
  const nameOf = useCallback((id: string) => (id === me.id ? "You" : (names[id] ?? "Someone")), [names, me.id]);

  const role = doc.role;
  const editable = role !== null && canEdit(role);
  const canComment = role !== null && role !== "viewer";

  // Commenters and viewers always see the text as it is; only editors switch modes.
  useEffect(() => {
    if (!editable && doc.suggesting) doc.setSuggesting(false);
  }, [editable, doc]);

  if (loadError || doc.error) {
    return (
      <main className="page-message">
        <p className="error">{doc.error ?? loadError}</p>
        <button type="button" onClick={() => navigate("/")}>
          Back to documents
        </button>
      </main>
    );
  }
  if (!doc.state) return <main className="page-message">Loading…</main>;

  const suggestionCount = new Set(findSuggestionRanges(doc.state.doc).map((r) => r.mark.attrs.suggestion_id)).size;

  return (
    <ProseMirror
      state={doc.state}
      dispatchTransaction={doc.dispatch}
      nodeViewComponents={nodeViewComponents}
      editable={() => editable}
      attributes={{ class: `editor${doc.suggesting ? " suggesting" : ""}`, spellcheck: "true" }}
    >
      <EditableContext.Provider value={editable && !doc.suggesting}>
        <div className="document-page">
          <header className="topbar">
            <a
              href="/"
              className="back"
              onClick={(e) => {
                e.preventDefault();
                navigate("/");
              }}
            >
              ← Documents
            </a>
            <span className={`status ${doc.status}`} title={doc.status}>
              {doc.status === "online" ? "Saved" : doc.status === "connecting" ? "Connecting…" : "Offline — reconnecting"}
            </span>
            <div className="presence" aria-label="Who is here">
              {uniqueUsers(doc.presence).map((u) => (
                <span key={u.id} className="avatar" style={{ background: u.color }} title={u.name}>
                  {initials(u.name)}
                </span>
              ))}
            </div>
            <div className="spacer" />
            {editable && (
              <div className="mode" role="group" aria-label="Mode">
                <button type="button" className={doc.suggesting ? "" : "active"} onClick={() => doc.setSuggesting(false)}>
                  Editing
                </button>
                <button type="button" className={doc.suggesting ? "active" : ""} onClick={() => doc.setSuggesting(true)}>
                  Suggesting
                </button>
              </div>
            )}
            {!editable && <span className="badge">{role === "commenter" ? "Can comment" : "View only"}</span>}
            {editable && suggestionCount > 0 && <ResolveAll count={suggestionCount} />}
            <ExportMenu documentId={documentId} />
            <button type="button" onClick={() => setPanel(panel === "history" ? "none" : "history")}>
              History
            </button>
            {role === "owner" && (
              <button type="button" className="primary" onClick={() => setPanel("share")}>
                Share
              </button>
            )}
          </header>

          {editable && <Toolbar extra={canComment && <CommentButton onComment={setPending} />} />}
          {!editable && canComment && (
            <CommentOnlyToolbar>
              <CommentButton onComment={setPending} />
            </CommentOnlyToolbar>
          )}
          {doc.notice && <div className="notice">{doc.notice}</div>}

          {panel === "history" ? (
            <HistoryPanel
              documentId={documentId}
              currentVersion={getVersion(doc.state)}
              canEdit={editable}
              canComment={canComment}
              nameOf={nameOf}
              onClose={() => setPanel("none")}
            />
          ) : (
            <div className="workspace">
              <div className="paper">
                <ProseMirrorDoc />
                <ThreadFollower />
              </div>
              <div className="margin-column">
                <label className="meta show-resolved">
                  <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> Show resolved
                </label>
                <Margin
                  documentId={documentId}
                  threads={threads}
                  canComment={canComment}
                  canResolveSuggestions={editable}
                  nameOf={nameOf}
                  pending={pending}
                  onPendingDone={() => setPending(null)}
                  onThreadsChanged={loadThreads}
                  showResolved={showResolved}
                />
              </div>
            </div>
          )}

          {panel === "share" && info && (
            <ShareDialog
              documentId={documentId}
              members={info.members}
              meId={me.id}
              onChanged={loadInfo}
              onClose={() => setPanel("none")}
            />
          )}
        </div>
      </EditableContext.Provider>
    </ProseMirror>
  );
}

function CommentButton({ onComment }: { onComment: (range: PendingComment) => void }) {
  const state = useEditorState();
  const start = useEditorEventCallback((view) => {
    if (!view || view.state.selection.empty) return;
    const range = { from: view.state.selection.from, to: view.state.selection.to };
    view.dispatch(view.state.tr.setMeta(pendingCommentKey, range));
    onComment(range);
  });
  return (
    <button
      type="button"
      className="tool comment-tool"
      disabled={!state || state.selection.empty}
      onMouseDown={(e) => e.preventDefault()}
      onClick={start}
      data-tip={state?.selection.empty ? "Select text to comment" : "Comment on the selection"}
    >
      <MessageSquarePlus size={18} strokeWidth={2} aria-hidden="true" />
      <span>Comment</span>
    </button>
  );
}

/** When the cursor enters commented text, highlight that thread in the margin. */
function ThreadFollower() {
  const state = useEditorState();
  const set = useEditorEventCallback((view, id: string | null) => {
    if (view && activeThreadKey.getState(view.state) !== id) view.dispatch(view.state.tr.setMeta(activeThreadKey, id));
  });
  const id = state ? threadAtSelection(state) : null;
  useEffect(() => {
    if (id) duringReactWork(() => set(id));
  }, [id, set]);
  return null;
}

function ResolveAll({ count }: { count: number }) {
  const run = useEditorEventCallback((view, action: "accept" | "reject") => {
    if (!view) return;
    if (!confirm(`${action === "accept" ? "Accept" : "Reject"} ${count === 1 ? "the suggestion" : `all ${count} suggestions`}?`)) return;
    const resolved = resolveSuggestions(view.state.doc, action);
    const tr = view.state.tr.setMeta(DIRECT, true);
    for (const step of resolved.steps) tr.step(step);
    view.dispatch(tr);
  });
  return (
    <div className="resolve-all">
      <span className="meta">
        {count} {count === 1 ? "suggestion" : "suggestions"}
      </span>
      <button type="button" onClick={() => run("accept")}>
        Accept all
      </button>
      <button type="button" onClick={() => run("reject")}>
        Reject all
      </button>
    </div>
  );
}

function ExportMenu({ documentId }: { documentId: string }) {
  const state = useEditorState();
  function download(name: string, type: string, content: string) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <select
      aria-label="Export"
      value=""
      onChange={(e) => {
        if (!state) return;
        const base = (state.doc.firstChild?.textContent || "document").replace(/[^\w\- ]+/g, "").trim() || "document";
        if (e.target.value === "md") location.href = `/api/documents/${documentId}/export.md`;
        if (e.target.value === "json") download(`${base}.json`, "application/json", JSON.stringify(state.doc.toJSON(), null, 2));
        if (e.target.value === "html") {
          const div = document.createElement("div");
          div.appendChild(DOMSerializer.fromSchema(state.schema).serializeFragment(state.doc.content));
          download(`${base}.html`, "text/html", `<!doctype html><meta charset="utf-8"><title>${escapeHtml(base)}</title>\n${div.innerHTML}`);
        }
      }}
    >
      <option value="" disabled>
        Export
      </option>
      <option value="md">Markdown</option>
      <option value="html">HTML</option>
      <option value="json">JSON</option>
    </select>
  );
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function uniqueUsers(presence: Array<{ user: { id: string; name: string; color: string } }>) {
  const seen = new Map<string, { id: string; name: string; color: string }>();
  for (const p of presence) seen.set(p.user.id, p.user);
  return [...seen.values()];
}

function initials(name: string) {
  return name
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}
