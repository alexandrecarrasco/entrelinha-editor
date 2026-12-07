import { Plugin } from "prosemirror-state";
import type { EditorState } from "prosemirror-state";

/**
 * The "/" menu: typing a slash at the start of an empty paragraph offers the blocks that can
 * go there. The menu itself is a React component; this plugin only hands it the keys
 * (arrows, Enter, Escape) while it is open, before the normal keymaps see them.
 */
export const slashKeys: { handler: ((event: KeyboardEvent) => boolean) | null } = { handler: null };

export function slashMenuPlugin() {
  return new Plugin({
    props: {
      handleKeyDown: (_view, event) => slashKeys.handler?.(event) ?? false,
    },
  });
}

/** The slash query at the cursor: "/hea" gives { query: "hea", from, to }, or null. */
export function slashQuery(state: EditorState): { query: string; from: number; to: number } | null {
  const { $head, empty } = state.selection;
  const block = $head.parent;
  if (!empty || block.type.name !== "paragraph" || $head.parentOffset !== block.content.size) return null;
  if (block.childCount !== 1 || !block.firstChild!.isText || block.firstChild!.marks.length > 0) return null;
  const match = /^\/([a-z0-9 ]{0,20})$/i.exec(block.textContent);
  if (!match) return null;
  return { query: match[1]!.toLowerCase(), from: $head.start(), to: $head.pos };
}
