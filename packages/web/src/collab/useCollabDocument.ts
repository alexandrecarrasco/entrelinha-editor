import { reactKeys } from "@handlewithcare/react-prosemirror";
import { checkStepsAllowed, isSuggestionMark, newUuid, suggestSteps } from "@entrelinha/schema";
import { collab, getVersion, receiveTransaction, sendableSteps } from "prosemirror-collab";
import { history, isHistoryTransaction } from "prosemirror-history";
import { EditorState, Selection, TextSelection, type Transaction } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { ReplaceAroundStep, ReplaceStep, Step } from "prosemirror-transform";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Role } from "../api.js";
import { notify } from "../notify.js";
import { EDITOR_EXTENSIONS, kit } from "../extensions.js";
import { editorInputRules, editorKeymap } from "../editor/commands.js";
import { slashMenuPlugin } from "../editor/slashMenu.js";
import { activeThreadPlugin, pasteCleanupPlugin, pendingCommentPlugin, presenceKey, presencePlugin, selectionSyncPlugin, syncSelectionFromDOM } from "../editor/plugins.js";
import { CollabConnection, type ConnectionStatus, type RemotePresence, type StepsMessage } from "./connection.js";

/**
 * True while React is rendering or running effects, where flushSync is not allowed.
 * Dispatches from there (layout effects of editor components) render on the normal schedule.
 */
let renderingNow = false;
export function duringReactWork<T>(fn: () => T): T {
  const was = renderingNow;
  renderingNow = true;
  try {
    return fn();
  } finally {
    renderingNow = was;
  }
}

/** Steps sent at once: the server takes up to 1000, and a long time offline can gather more. */
const MAX_STEPS_PER_MESSAGE = 500;
/** With no answer to sent steps after this long, the link is taken as dead and reopened. */
const ANSWER_TIMEOUT_MS = 15_000;
/** After the server fails to store steps (not refuses them), they are sent again this much later. */
const RETRY_MS = 2_000;

/** Transactions with this meta skip suggestion mode (accepting, rejecting, commenting). */
export const DIRECT = "entrelinha-direct";

export interface CollabDocument {
  state: EditorState | null;
  dispatch: (tr: Transaction) => void;
  role: Role | null;
  status: ConnectionStatus;
  /** True while the editor holds changes the server has not confirmed storing. */
  unsaved: boolean;
  presence: RemotePresence[];
  /** Bumped whenever the server says comment threads changed. */
  threadsRevision: number;
  error: string | null;
  suggesting: boolean;
  setSuggesting: (on: boolean) => void;
}

export function useCollabDocument(documentId: string, userId: string): CollabDocument {
  // The server only takes a client id that starts with its user's id.
  const clientId = useMemo(() => `${userId}:${newUuid()}`, [userId]);
  const [state, setState] = useState<EditorState | null>(null);
  const [role, setRole] = useState<Role | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [presence, setPresence] = useState<RemotePresence[]>([]);
  const [threadsRevision, setThreadsRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [suggesting, setSuggestingState] = useState(false);

  const stateRef = useRef<EditorState | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const connRef = useRef<CollabConnection | null>(null);
  const inFlight = useRef(false);
  const answerTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** True from a failed save until one works, so the failure is announced once. */
  const failing = useRef(false);
  const ready = useRef(false);
  const early = useRef<StepsMessage[]>([]);
  const suggestingRef = useRef(false);
  /** Why the server refused our last steps; set until a fresh copy of the document arrives. */
  const refusedRef = useRef<string | null>(null);
  const presenceRef = useRef(new Map<string, RemotePresence>());
  const presenceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const commit = useCallback((next: EditorState) => {
    stateRef.current = next;
    // The view reads its state from React. Render now, not at the next frame, or input that
    // arrives in between (a click then immediate typing) is applied to the old selection.
    if (renderingNow) setState(next);
    else flushSync(() => setState(next));
  }, []);

  /**
   * Before showing what came from others: a caret the person has just moved may not have
   * reached the state yet, and rendering would put it back where it was.
   */
  const keepCaret = useCallback(() => {
    const view = viewRef.current;
    if (view && view.state === stateRef.current && view.hasFocus()) syncSelectionFromDOM(view);
  }, []);

  // Read-only handle for browser tests and debugging.
  useEffect(() => {
    (window as unknown as { __entrelinha?: unknown }).__entrelinha = {
      selection: () => stateRef.current?.selection.toJSON(),
      doc: () => stateRef.current?.doc.toJSON(),
    };
  }, []);

  /** Nothing is on its way to the server any more: answered, or the link went down. */
  const settle = useCallback(() => {
    inFlight.current = false;
    clearTimeout(answerTimer.current);
  }, []);

  const trySend = useCallback(() => {
    const current = stateRef.current;
    if (!current || inFlight.current || !ready.current) return;
    const sendable = sendableSteps(current);
    if (!sendable) return;
    inFlight.current = true;
    connRef.current?.sendSteps(
      sendable.version,
      // The first ones only; the rest follow when these are confirmed.
      sendable.steps.slice(0, MAX_STEPS_PER_MESSAGE).map((s) => s.toJSON()),
    );
    // Every outcome has an answer. Silence means the message or its answer was lost:
    // joining again from our version brings what we missed, and sends what is unconfirmed.
    clearTimeout(answerTimer.current);
    answerTimer.current = setTimeout(() => connRef.current?.reconnect(), ANSWER_TIMEOUT_MS);
  }, []);

  const pushPresenceToEditor = useCallback(() => {
    const list = [...presenceRef.current.values()];
    setPresence(list);
    keepCaret();
    const current = stateRef.current;
    if (current) commit(current.apply(current.tr.setMeta(presenceKey, list)));
  }, [commit, keepCaret]);

  const applySteps = useCallback(
    (msg: StepsMessage) => {
      if (ready.current) keepCaret();
      const current = stateRef.current;
      if (!current || !ready.current) {
        early.current.push(msg);
        return;
      }
      const local = getVersion(current);
      if (msg.version > local) {
        // We missed something: join again from our version.
        connRef.current?.reconnect();
        return;
      }
      const fresh = msg.steps.slice(local - msg.version);
      if (fresh.length === 0) return;
      const tr = receiveTransaction(
        current,
        fresh.map((s) => Step.fromJSON(current.schema, s.step)),
        fresh.map((s) => s.client_id),
        { mapSelectionBackward: true },
      );
      commit(current.apply(tr));
      if (fresh.some((s) => s.client_id === clientId)) {
        settle();
        failing.current = false;
      }
      trySend();
    },
    [clientId, commit, keepCaret, trySend, settle],
  );

  const flushEarly = useCallback(() => {
    const queued = early.current.sort((a, b) => a.version - b.version);
    early.current = [];
    for (const msg of queued) applySteps(msg);
  }, [applySteps]);

  useEffect(() => {
    ready.current = false;
    stateRef.current = null;
    setState(null);
    const conn = new CollabConnection(
      documentId,
      clientId,
      {
        init(json, version, newRole, list, serverExtensions) {
          if (serverExtensions.join() !== kit.extensions.join()) {
            setError(
              `This editor and the server use different extensions (editor: ${kit.extensions.join(", ") || "none"}; ` +
                `server: ${serverExtensions.join(", ") || "none"}). Reload the page; if it persists, the installation is misconfigured.`,
            );
            conn.close();
            return;
          }
          const doc = kit.docFromJSON(json);
          const created = EditorState.create({
            doc,
            plugins: [
              reactKeys(),
              slashMenuPlugin(),
              selectionSyncPlugin((view) => (viewRef.current = view)),
              pasteCleanupPlugin(),
              collab({ version, clientID: clientId }),
              history(),
              ...EDITOR_EXTENSIONS.flatMap((e) => e.plugins?.(kit.schema) ?? []),
              ...editorKeymap(kit.schema),
              editorInputRules(kit.schema),
              presencePlugin(),
              activeThreadPlugin(),
              pendingCommentPlugin(),
            ],
          });
          const refused = refusedRef.current;
          refusedRef.current = null;
          if (refused !== null) {
            showNotice(`Your last change was not saved: ${refused}`);
          } else if (stateRef.current && sendableSteps(stateRef.current)) {
            setError("The connection was reset and your last unsaved changes could not be kept.");
          }
          ready.current = true;
          settle();
          setRole(newRole as Role);
          presenceRef.current = new Map(list.map((p) => [p.client_id, p]));
          commit(created);
          pushPresenceToEditor();
          flushEarly();
        },
        resume(_version, newRole, list) {
          ready.current = true;
          settle();
          setRole(newRole as Role);
          presenceRef.current = new Map(list.map((p) => [p.client_id, p]));
          pushPresenceToEditor();
          flushEarly();
          trySend();
        },
        steps: applySteps,
        rejected(version) {
          settle();
          const current = stateRef.current;
          // Resend only once we hold the steps that beat us; they are on their way otherwise.
          if (current && getVersion(current) >= version) trySend();
        },
        presence(p) {
          presenceRef.current.set(p.client_id, p);
          pushPresenceToEditor();
        },
        left(id) {
          presenceRef.current.delete(id);
          pushPresenceToEditor();
        },
        threads() {
          setThreadsRevision((n) => n + 1);
        },
        role(newRole) {
          setRole(newRole as Role);
        },
        status(s) {
          setStatus(s);
          if (s !== "online") {
            ready.current = false;
            settle();
          }
        },
        error(message, fatal, refused) {
          if (fatal) setError(message);
          else if (refused) {
            // The refused steps would be sent again on every reconnect: drop them by joining
            // afresh, which replaces the document with the server's copy.
            refusedRef.current = message;
            ready.current = false;
            settle();
            conn.reconnect();
          } else {
            // The server could not store the steps this time (its database was away, say).
            // They are still ours to send: try again shortly, and say so once.
            settle();
            if (!failing.current) notify(`Saving failed (${message}). Trying again…`, "error");
            failing.current = true;
            clearTimeout(retryTimer.current);
            retryTimer.current = setTimeout(trySend, RETRY_MS);
          }
        },
      },
      () => (stateRef.current && refusedRef.current === null ? getVersion(stateRef.current) : null),
    );
    connRef.current = conn;
    conn.open();
    return () => {
      conn.close();
      connRef.current = null;
      clearTimeout(answerTimer.current);
      clearTimeout(retryTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId]);

  // Closing or reloading the page with changes the server has not stored would lose them:
  // the browser asks first.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (stateRef.current && sendableSteps(stateRef.current)) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const showNotice = (message: string) => notify(message);

  const schedulePresence = useCallback(() => {
    if (presenceTimer.current) return;
    presenceTimer.current = setTimeout(() => {
      presenceTimer.current = undefined;
      const current = stateRef.current;
      if (current) connRef.current?.sendPresence(current.selection.anchor, current.selection.head);
    }, 80);
  }, []);

  const dispatch = useCallback(
    (tr: Transaction) => {
      const current = stateRef.current;
      if (!current) return;
      // Undo and redo replay what was already done (often a suggestion): they are not new edits.
      if (tr.docChanged && suggestingRef.current && !tr.getMeta(DIRECT) && !isHistoryTransaction(tr)) {
        const converted = toSuggestion(current, tr, userId);
        if (!converted) {
          showNotice("This change can't be made as a suggestion. Switch to editing to make it.");
          return;
        }
        tr = converted;
      } else if (tr.docChanged && !tr.getMeta(DIRECT) && !isHistoryTransaction(tr)) {
        tr = withoutOthersSuggestions(current, tr, userId);
      }
      commit(current.apply(tr));
      if (tr.docChanged) trySend();
      if (tr.docChanged || tr.selectionSet) schedulePresence();
    },
    [commit, trySend, schedulePresence, userId],
  );

  const setSuggesting = useCallback((on: boolean) => {
    suggestingRef.current = on;
    setSuggestingState(on);
  }, []);

  const unsaved = state !== null && sendableSteps(state) !== null;
  return { state, dispatch, role, status, unsaved, presence, threadsRevision, error, suggesting, setSuggesting };
}

/** Rewrites a direct edit as a suggestion; null if it cannot be one. */
function toSuggestion(state: EditorState, tr: Transaction, userId: string): Transaction | null {
  const first = tr.steps[0];
  const backward =
    state.selection.empty &&
    tr.steps.length === 1 &&
    first instanceof ReplaceStep &&
    first.slice.size === 0 &&
    first.to === state.selection.from;
  const result = suggestSteps(state.doc, tr.steps, { authorId: userId }, { backward });
  if (!result) return null;
  const out = state.tr;
  for (const step of result.transform.steps) out.step(step);
  const cursor = result.cursor ?? out.mapping.map(state.selection.head);
  out.setSelection(TextSelection.near(out.doc.resolve(Math.min(cursor, out.doc.content.size))));
  if (tr.scrolledIntoView) out.scrollIntoView();
  return out;
}

/**
 * A direct edit must not come out signed by someone else: text typed in the middle of
 * another person's pending suggestion would take its mark, and read as their words. Their
 * marks are taken off what the edit inserts. The exception is a paste or drop that only
 * moves their suggestion as it reads, which stays a suggestion. (Undo and redo do not come
 * here: they put back what was there.)
 */
function withoutOthersSuggestions(state: EditorState, tr: Transaction, userId: string): Transaction {
  const others = (mark: { type: string; attrs?: { author_id?: unknown } }) =>
    (mark.type === "insertion" || mark.type === "deletion") && mark.attrs?.author_id !== userId;
  const inserts = tr.steps.some(
    (step) =>
      (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) &&
      hasMark(step.slice.content, (m) => isSuggestionMark(m) && m.attrs.author_id !== userId),
  );
  if (!inserts) return tr;
  const moved = tr.getMeta("uiEvent") === "paste" || tr.getMeta("uiEvent") === "drop";
  if (moved && checkStepsAllowed(state.doc, tr.steps, { id: userId, role: "editor" }) === null) return tr;

  const strip = (json: unknown): unknown => {
    if (Array.isArray(json)) return json.map(strip);
    if (typeof json !== "object" || json === null) return json;
    const node = { ...(json as Record<string, unknown>) };
    if (Array.isArray(node.marks)) {
      const kept = (node.marks as Array<{ type: string }>).filter((m) => !others(m));
      if (kept.length > 0) node.marks = kept;
      else delete node.marks;
    }
    if (Array.isArray(node.content)) node.content = strip(node.content);
    return node;
  };

  const out = state.tr;
  for (const step of tr.steps) {
    const json = step.toJSON() as { slice?: { content?: unknown } };
    const rewritten =
      (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) && json.slice?.content
        ? Step.fromJSON(state.schema, { ...json, slice: { ...json.slice, content: strip(json.slice.content) } })
        : step;
    out.step(rewritten);
  }
  // Marks change no positions, so the selection and the rest carry over as they were.
  out.setSelection(Selection.fromJSON(out.doc, tr.selection.toJSON()));
  if (tr.storedMarksSet) out.setStoredMarks(tr.storedMarks?.filter((m) => !(isSuggestionMark(m) && m.attrs.author_id !== userId)) ?? null);
  if (tr.scrolledIntoView) out.scrollIntoView();
  for (const [key, value] of Object.entries((tr as unknown as { meta: Record<string, unknown> }).meta)) out.setMeta(key, value);
  return out;
}

function hasMark(fragment: import("prosemirror-model").Fragment, test: (mark: import("prosemirror-model").Mark) => boolean): boolean {
  let found = false;
  fragment.descendants((node) => {
    if (node.marks.some(test)) found = true;
    return !found;
  });
  return found;
}
