import { storableText } from "@entrelinha/schema";
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import type { RemotePresence } from "../collab/connection.js";

/*
 * Remote cursors and selections. The presence list lives in React; it reaches the plugin
 * through a transaction meta, and the decorations are rebuilt from it.
 */
export const presenceKey = new PluginKey<RemotePresence[]>("presence");

export function presencePlugin() {
  return new Plugin<RemotePresence[]>({
    key: presenceKey,
    state: {
      init: () => [],
      apply: (tr, value) => (tr.getMeta(presenceKey) as RemotePresence[] | undefined) ?? value,
    },
    props: {
      decorations(state) {
        const size = state.doc.content.size;
        const decos: Decoration[] = [];
        for (const p of presenceKey.getState(state) ?? []) {
          if (p.anchor === null || p.head === null) continue;
          const anchor = Math.min(Math.max(p.anchor, 0), size);
          const head = Math.min(Math.max(p.head, 0), size);
          const from = Math.min(anchor, head);
          const to = Math.max(anchor, head);
          if (from < to) {
            decos.push(Decoration.inline(from, to, { class: "remote-selection", style: `background:${p.user.color}33` }));
          }
          decos.push(
            Decoration.widget(head, () => cursorWidget(p), {
              key: `cursor-${p.client_id}-${p.user.color}-${p.user.name}`,
              side: 1,
            }),
          );
        }
        return DecorationSet.create(state.doc, decos);
      },
    },
  });
}

function cursorWidget(p: RemotePresence) {
  const caret = document.createElement("span");
  caret.className = "remote-cursor";
  caret.style.borderColor = p.user.color;
  const label = document.createElement("span");
  label.className = "remote-cursor-label";
  label.style.background = p.user.color;
  // The name is drawn by CSS from an attribute, so it never becomes part of the text
  // (copying, find-in-page, screen readers reading the paragraph).
  label.dataset.name = p.user.name;
  caret.appendChild(label);
  return caret;
}

/**
 * The text a comment is being written about. It follows other people's edits while the
 * comment is typed, and becomes null if that text is deleted.
 */
export const pendingCommentKey = new PluginKey<{ from: number; to: number } | null>("pendingComment");

export function pendingCommentPlugin() {
  return new Plugin<{ from: number; to: number } | null>({
    key: pendingCommentKey,
    state: {
      init: () => null,
      apply: (tr, value) => {
        const meta = tr.getMeta(pendingCommentKey) as { from: number; to: number } | null | undefined;
        if (meta !== undefined) return meta;
        if (!value || !tr.docChanged) return value;
        const from = tr.mapping.map(value.from, 1);
        const to = tr.mapping.map(value.to, -1);
        return from < to ? { from, to } : null;
      },
    },
  });
}

/** Highlights the comment thread the user is looking at. */
export const activeThreadKey = new PluginKey<string | null>("activeThread");

export function activeThreadPlugin() {
  return new Plugin<string | null>({
    key: activeThreadKey,
    state: {
      init: () => null,
      apply: (tr, value) => {
        const meta = tr.getMeta(activeThreadKey) as string | null | undefined;
        return meta === undefined ? value : meta;
      },
    },
    props: {
      decorations(state) {
        const thread = activeThreadKey.getState(state);
        if (!thread) return null;
        const decos = threadRanges(state, thread).map((r) => Decoration.inline(r.from, r.to, { class: "comment-active" }));
        return DecorationSet.create(state.doc, decos);
      },
    },
  });
}

/** Where each comment thread is anchored in the document. */
export function threadRanges(state: EditorState, threadId?: string) {
  const ranges: Array<{ threadId: string; from: number; to: number }> = [];
  state.doc.descendants((node, pos) => {
    if (!node.isInline) return true;
    for (const mark of node.marks) {
      if (mark.type.name !== "comment") continue;
      const id = mark.attrs.thread_id as string;
      if (threadId && id !== threadId) continue;
      const last = ranges.findLast((r) => r.threadId === id);
      if (last && last.to === pos) last.to = pos + node.nodeSize;
      else ranges.push({ threadId: id, from: pos, to: pos + node.nodeSize });
    }
    return false;
  });
  return ranges;
}

/** The thread whose comment mark the cursor is in, if any. */
export function threadAtSelection(state: EditorState): string | null {
  const { $from } = state.selection;
  const marks = $from.marksAcross?.($from) ?? $from.marks();
  const all = [...marks, ...($from.nodeAfter?.marks ?? [])];
  const mark = all.find((m) => m.type.name === "comment");
  return mark ? (mark.attrs.thread_id as string) : null;
}

/** Leaves out of pasted text the characters the server cannot store: it would refuse the whole change. */
export function pasteCleanupPlugin() {
  return new Plugin({ props: { transformPastedText: storableText, transformPastedHTML: storableText } });
}

/**
 * The browser reports a new selection (after a click, or a key like End) a moment later
 * than the click itself. A key pressed in between would act on the old selection, so before
 * handling a key or an input, take the selection from the DOM if it moved.
 */
export function selectionSyncPlugin(onView?: (view: EditorView | null) => void) {
  return new Plugin({
    view: (view) => {
      onView?.(view);
      return { destroy: () => onView?.(null) };
    },
    props: {
      handleDOMEvents: {
        keydown: syncSelectionFromDOM,
        // The caret has moved by now: a render before the browser reports it would undo the move.
        keyup: syncSelectionFromDOM,
        beforeinput: syncSelectionFromDOM,
      },
    },
  });
}

export function syncSelectionFromDOM(view: EditorView): boolean {
  const { state } = view;
  // Only plain text selections: node and table-cell selections are not what the DOM shows.
  if (!(state.selection instanceof TextSelection) || view.composing) return false;
  const sel = (view.root as Document).getSelection?.();
  if (!sel?.anchorNode || !sel.focusNode || !view.dom.contains(sel.anchorNode) || !view.dom.contains(sel.focusNode)) {
    return false;
  }
  try {
    const anchor = view.posAtDOM(sel.anchorNode, sel.anchorOffset);
    const head = view.posAtDOM(sel.focusNode, sel.focusOffset);
    if (anchor === state.selection.anchor && head === state.selection.head) return false;
    const next = TextSelection.between(state.doc.resolve(anchor), state.doc.resolve(head));
    view.dispatch(state.tr.setSelection(next));
  } catch {
    // The DOM selection is somewhere ProseMirror cannot map (a node view's controls).
  }
  return false;
}
