import { ProseMirror, ProseMirrorDoc, useEditorEffect, useEditorEventCallback, useEditorState } from "@handlewithcare/react-prosemirror";
import { canEdit, findSuggestionRanges, resolveSuggestions } from "@entrelinha/schema";
import { getVersion } from "prosemirror-collab";
import { DOMSerializer } from "prosemirror-model";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ask } from "../ask.js";
import { api, type DocumentInfo, type Me, type Thread } from "../api.js";
import { DIRECT, duringReactWork, useCollabDocument } from "../collab/useCollabDocument.js";
import { HistoryPanel } from "../components/HistoryPanel.js";
import { Margin, type PendingComment } from "../components/Margin.js";
import { SelectionBubble } from "../components/SelectionBubble.js";
import { ShareDialog } from "../components/ShareDialog.js";
import { SlashMenu } from "../components/SlashMenu.js";
import { AccountMenu, Avatar, type Person } from "../components/People.js";
import { Popover } from "../components/Popover.js";
import { CommentOnlyToolbar, Toolbar } from "../components/Toolbar.js";
import { ArrowLeft, Check, Download, FileCode, FileJson, FileText, History, MessageSquarePlus, UserPlus, X } from "lucide-react";
import { EditableContext, nodeViewComponents } from "../editor/nodeViews.js";
import { threadAtSelection, activeThreadKey, pendingCommentKey } from "../editor/plugins.js";
import { navigate } from "../router.js";

export function DocumentPage({ documentId, me }: { documentId: string; me: Me }) {
  const doc = useCollabDocument(documentId, me.id);
  const [info, setInfo] = useState<DocumentInfo | null>(null);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [agents, setAgents] = useState<ReadonlySet<string>>(new Set());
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
    const bots = new Set(agents);
    for (const m of info?.members ?? []) {
      known[m.id] = m.display_name;
      if (m.kind === "agent") bots.add(m.id);
    }
    if (bots.size !== agents.size) setAgents(bots);
    const missing = authorIds.filter((id) => !known[id]);
    if (missing.length === 0) {
      if (Object.keys(known).length !== Object.keys(names).length) setNames(known);
      return;
    }
    api<Array<{ id: string; kind: string; display_name: string }>>(`/api/users?ids=${missing.join(",")}`).then((users) => {
      for (const u of users) {
        known[u.id] = u.display_name;
        if (u.kind === "agent") bots.add(u.id);
      }
      setNames(known);
      setAgents(new Set(bots));
    }, () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info, authorIds.join(",")]);
  const nameOf = useCallback((id: string) => (id === me.id ? "You" : (names[id] ?? "Someone")), [names, me.id]);
  const personOf = useCallback(
    (id: string): Person => ({
      id,
      name: nameOf(id),
      realName: id === me.id ? me.display_name : (names[id] ?? "?"),
      agent: agents.has(id),
    }),
    [nameOf, agents, names, me],
  );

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

  /** Back to the list; leaving closes the link, so unsaved changes would be lost. */
  async function leave() {
    if (doc.unsaved) {
      const yes = await ask({
        title: "Leave without saving?",
        body: "Your last changes have not reached the server yet. If you leave now, they are lost.",
        confirm: "Leave",
        danger: true,
      });
      if (!yes) return;
    }
    navigate("/");
  }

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
              className="tool back"
              aria-label="Back to documents"
              data-tip="All documents"
              onClick={(e) => {
                e.preventDefault();
                void leave();
              }}
            >
              <ArrowLeft size={18} strokeWidth={2} aria-hidden="true" />
            </a>
            <span className="topbar-title">{doc.state.doc.firstChild?.textContent || "Untitled"}</span>
            <span className={`status ${doc.status}`} title={doc.status}>
              {doc.status === "online"
                ? doc.unsaved
                  ? "Saving…"
                  : "Saved"
                : doc.status === "connecting"
                  ? "Connecting…"
                  : doc.unsaved
                    ? "Offline — changes not saved yet"
                    : "Offline — reconnecting"}
            </span>
            <div className="spacer" />
            <div className="presence" aria-label="Who is here">
              {uniqueUsers(doc.presence).map((u) => (
                <Avatar key={u.id} id={u.id} name={u.name} color={u.color} agent={agents.has(u.id)} />
              ))}
            </div>
            {editable && (
              <div className="mode" role="group" aria-label="Mode">
                <button type="button" className={doc.suggesting ? "" : "active"} aria-pressed={!doc.suggesting} onClick={() => doc.setSuggesting(false)}>
                  Editing
                </button>
                <button type="button" className={doc.suggesting ? "active" : ""} aria-pressed={doc.suggesting} onClick={() => doc.setSuggesting(true)}>
                  Suggesting
                </button>
              </div>
            )}
            {!editable && <span className="badge">{role === "commenter" ? "Can comment" : "View only"}</span>}
            {editable && suggestionCount > 0 && panel !== "history" && <ResolveAll count={suggestionCount} />}
            <ExportMenu documentId={documentId} />
            <button
              type="button"
              className={`tool${panel === "history" ? " active" : ""}`}
              aria-label="History"
              aria-pressed={panel === "history"}
              data-tip="History"
              onClick={() => setPanel(panel === "history" ? "none" : "history")}
            >
              <History size={18} strokeWidth={2} aria-hidden="true" />
            </button>
            {role === "owner" && (
              <button type="button" className="primary share-button" onClick={() => setPanel("share")}>
                <UserPlus size={16} strokeWidth={2.2} aria-hidden="true" />
                <span>Share</span>
              </button>
            )}
            <AccountMenu me={me} />
          </header>

          {editable && panel !== "history" && <Toolbar extra={canComment && <CommentButton onComment={setPending} />} />}
          {!editable && canComment && panel !== "history" && (
            <CommentOnlyToolbar>
              <CommentButton onComment={setPending} />
            </CommentOnlyToolbar>
          )}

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
                {editable && !doc.suggesting && <SlashMenu />}
                {canComment && !pending && (
                  <SelectionBubble canFormat={editable}>
                    <CommentButton onComment={setPending} compact />
                  </SelectionBubble>
                )}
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
                  personOf={personOf}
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
              pending={info.pending ?? []}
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

function CommentButton({ onComment, compact = false }: { onComment: (range: PendingComment) => void; compact?: boolean }) {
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
      aria-label={compact ? "Add comment" : "Comment"}
      data-tip={compact ? undefined : state?.selection.empty ? "Select text to comment" : "Comment on the selection"}
    >
      <MessageSquarePlus size={compact ? 16 : 18} strokeWidth={2} aria-hidden="true" />
      <span aria-hidden={compact}>Comment</span>
    </button>
  );
}

/** When the cursor enters commented text, highlight that thread in the margin. */
function ThreadFollower() {
  const state = useEditorState();
  const id = state ? threadAtSelection(state) : null;
  // An editor effect, not a plain one: it runs only once the document is on the page. When
  // this component mounts again (coming back from History) a plain effect ran too early and
  // the error took the whole page down.
  useEditorEffect(
    (view) => {
      if (!id || !view || activeThreadKey.getState(view.state) === id) return;
      duringReactWork(() => view.dispatch(view.state.tr.setMeta(activeThreadKey, id)));
    },
    [id],
  );
  return null;
}

function ResolveAll({ count }: { count: number }) {
  const apply = useEditorEventCallback((view, action: "accept" | "reject") => {
    if (!view) return;
    const resolved = resolveSuggestions(view.state.doc, action);
    const tr = view.state.tr.setMeta(DIRECT, true);
    for (const step of resolved.steps) tr.step(step);
    view.dispatch(tr);
  });
  async function run(action: "accept" | "reject") {
    const what = count === 1 ? "the suggestion" : `all ${count} suggestions`;
    const yes = await ask({
      title: `${action === "accept" ? "Accept" : "Reject"} ${what}?`,
      body: action === "accept" ? "The suggested text becomes part of the document." : "The suggested changes are discarded.",
      confirm: action === "accept" ? "Accept all" : "Reject all",
      danger: action === "reject",
    });
    if (yes) apply(action);
  }
  return (
    <div className="resolve-all">
      <span className="count">
        {count} {count === 1 ? "suggestion" : "suggestions"}
      </span>
      <button type="button" className="tool" aria-label="Accept all" data-tip="Accept all" onClick={() => void run("accept")}>
        <Check size={18} strokeWidth={2.2} aria-hidden="true" />
      </button>
      <button type="button" className="tool" aria-label="Reject all" data-tip="Reject all" onClick={() => void run("reject")}>
        <X size={18} strokeWidth={2.2} aria-hidden="true" />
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
  function run(format: "md" | "html" | "json") {
    if (!state) return;
    const base = (state.doc.firstChild?.textContent || "document").replace(/[^\w\- ]+/g, "").trim() || "document";
    if (format === "md") location.href = `/api/documents/${documentId}/export.md`;
    if (format === "json") download(`${base}.json`, "application/json", JSON.stringify(state.doc.toJSON(), null, 2));
    if (format === "html") {
      const div = document.createElement("div");
      div.appendChild(DOMSerializer.fromSchema(state.schema).serializeFragment(state.doc.content));
      download(`${base}.html`, "text/html", `<!doctype html><meta charset="utf-8"><title>${escapeHtml(base)}</title>\n${div.innerHTML}`);
    }
  }
  const formats = [
    { key: "md", label: "Markdown", hint: "Suggestions kept as CriticMarkup", icon: FileText },
    { key: "html", label: "HTML", hint: "For the web or email", icon: FileCode },
    { key: "json", label: "JSON", hint: "The document's full structure", icon: FileJson },
  ] as const;
  return (
    <Popover label="Export" tip="Export" align="right" button={<Download size={18} strokeWidth={2} aria-hidden="true" />}>
      {(close) => (
        <div role="menu" aria-label="Export">
          {formats.map((f) => (
            <button
              key={f.key}
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => {
                run(f.key);
                close();
              }}
            >
              <span className="menu-icon">
                <f.icon size={18} strokeWidth={2} aria-hidden="true" />
              </span>
              <span className="menu-label">
                {f.label}
                <small>{f.hint}</small>
              </span>
            </button>
          ))}
        </div>
      )}
    </Popover>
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

