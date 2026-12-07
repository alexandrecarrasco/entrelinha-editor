import { reactKeys } from "@handlewithcare/react-prosemirror";
import { newUuid, suggestSteps } from "@entrelinha/schema";
import { collab, getVersion, receiveTransaction, sendableSteps } from "prosemirror-collab";
import { history, isHistoryTransaction } from "prosemirror-history";
import { EditorState, TextSelection, type Transaction } from "prosemirror-state";
import { ReplaceStep, Step } from "prosemirror-transform";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Role } from "../api.js";
import { EDITOR_EXTENSIONS, kit } from "../extensions.js";
import { editorInputRules, editorKeymap } from "../editor/commands.js";
import { activeThreadPlugin, pendingCommentPlugin, presenceKey, presencePlugin, selectionSyncPlugin } from "../editor/plugins.js";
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

/** Transactions with this meta skip suggestion mode (accepting, rejecting, commenting). */
export const DIRECT = "entrelinha-direct";

export interface CollabDocument {
  state: EditorState | null;
  dispatch: (tr: Transaction) => void;
  role: Role | null;
  status: ConnectionStatus;
  presence: RemotePresence[];
  /** Bumped whenever the server says comment threads changed. */
  threadsRevision: number;
  error: string | null;
  /** A short message about an edit that could not be made (shown, then cleared). */
  notice: string | null;
  suggesting: boolean;
  setSuggesting: (on: boolean) => void;
}

export function useCollabDocument(documentId: string, userId: string): CollabDocument {
  const clientId = useMemo(() => newUuid(), []);
  const [state, setState] = useState<EditorState | null>(null);
  const [role, setRole] = useState<Role | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [presence, setPresence] = useState<RemotePresence[]>([]);
  const [threadsRevision, setThreadsRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [suggesting, setSuggestingState] = useState(false);

  const stateRef = useRef<EditorState | null>(null);
  const connRef = useRef<CollabConnection | null>(null);
  const inFlight = useRef(false);
  const ready = useRef(false);
  const early = useRef<StepsMessage[]>([]);
  const suggestingRef = useRef(false);
  /** Why the server refused our last steps; set until a fresh copy of the document arrives. */
  const refusedRef = useRef<string | null>(null);
  const presenceRef = useRef(new Map<string, RemotePresence>());
  const presenceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const commit = useCallback((next: EditorState) => {
    stateRef.current = next;
    // The view reads its state from React. Render now, not at the next frame, or input that
    // arrives in between (a click then immediate typing) is applied to the old selection.
    if (renderingNow) setState(next);
    else flushSync(() => setState(next));
  }, []);

  // Read-only handle for browser tests and debugging.
  useEffect(() => {
    (window as unknown as { __entrelinha?: unknown }).__entrelinha = {
      selection: () => stateRef.current?.selection.toJSON(),
      doc: () => stateRef.current?.doc.toJSON(),
    };
  }, []);

  const trySend = useCallback(() => {
    const current = stateRef.current;
    if (!current || inFlight.current || !ready.current) return;
    const sendable = sendableSteps(current);
    if (!sendable) return;
    inFlight.current = true;
    connRef.current?.sendSteps(
      sendable.version,
      sendable.steps.map((s) => s.toJSON()),
    );
  }, []);

  const pushPresenceToEditor = useCallback(() => {
    const list = [...presenceRef.current.values()];
    setPresence(list);
    const current = stateRef.current;
    if (current) commit(current.apply(current.tr.setMeta(presenceKey, list)));
  }, [commit]);

  const applySteps = useCallback(
    (msg: StepsMessage) => {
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
      if (fresh.some((s) => s.client_id === clientId)) inFlight.current = false;
      trySend();
    },
    [clientId, commit, trySend],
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
              selectionSyncPlugin(),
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
          inFlight.current = false;
          setRole(newRole as Role);
          presenceRef.current = new Map(list.map((p) => [p.client_id, p]));
          commit(created);
          pushPresenceToEditor();
          flushEarly();
        },
        resume(_version, newRole, list) {
          ready.current = true;
          inFlight.current = false;
          setRole(newRole as Role);
          presenceRef.current = new Map(list.map((p) => [p.client_id, p]));
          pushPresenceToEditor();
          flushEarly();
          trySend();
        },
        steps: applySteps,
        rejected(version) {
          inFlight.current = false;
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
            inFlight.current = false;
          }
        },
        error(message, fatal, refused) {
          if (fatal) setError(message);
          else if (refused) {
            // The refused steps would be sent again on every reconnect: drop them by joining
            // afresh, which replaces the document with the server's copy.
            refusedRef.current = message;
            ready.current = false;
            inFlight.current = false;
            conn.reconnect();
          } else showNotice(message);
        },
      },
      () => (stateRef.current && refusedRef.current === null ? getVersion(stateRef.current) : null),
    );
    connRef.current = conn;
    conn.open();
    return () => {
      conn.close();
      connRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId]);

  function showNotice(message: string) {
    setNotice(message);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 4000);
  }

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

  return { state, dispatch, role, status, presence, threadsRevision, error, notice, suggesting, setSuggesting };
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
