import { schema, type CalloutKind } from "@entrelinha/schema";
import {
  baseKeymap,
  chainCommands,
  exitCode,
  lift,
  setBlockType,
  toggleMark,
  wrapIn,
} from "prosemirror-commands";
import { redo, undo } from "prosemirror-history";
import {
  ellipsis,
  emDash,
  InputRule,
  inputRules,
  textblockTypeInputRule,
  wrappingInputRule,
} from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import type { MarkType, NodeType } from "prosemirror-model";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "prosemirror-schema-list";
import { NodeSelection, TextSelection, type Command, type EditorState, type Plugin } from "prosemirror-state";

const { nodes, marks } = schema;

export const toggleStrong = toggleMark(marks.strong);
export const toggleEm = toggleMark(marks.em);
export const toggleCode = toggleMark(marks.code);

export function setHeading(level: 1 | 2 | 3): Command {
  return setBlockType(nodes.heading, { level });
}
export const setParagraph = setBlockType(nodes.paragraph);
export const setCodeBlock = setBlockType(nodes.code_block);
export const wrapBulletList = wrapInList(nodes.bullet_list);
export const wrapOrderedList = wrapInList(nodes.ordered_list);
export const wrapBlockquote = wrapIn(nodes.blockquote);

export function wrapCallout(kind: CalloutKind = "info"): Command {
  return wrapIn(nodes.callout, { kind });
}

export const insertHorizontalRule: Command = (state, dispatch) => {
  if (!canInsert(state, nodes.horizontal_rule)) return false;
  dispatch?.(state.tr.replaceSelectionWith(nodes.horizontal_rule.create()).scrollIntoView());
  return true;
};

export function insertImage(assetId: string, alt = ""): Command {
  return (state, dispatch) => {
    if (!canInsert(state, nodes.image)) return false;
    dispatch?.(state.tr.replaceSelectionWith(nodes.image.create({ asset_id: assetId, alt })).scrollIntoView());
    return true;
  };
}

const insertHardBreak: Command = chainCommands(exitCode, (state, dispatch) => {
  dispatch?.(state.tr.replaceSelectionWith(nodes.hard_break.create()).scrollIntoView());
  return true;
});

/** Adds a link to the selection, or removes the link the cursor is in. */
export function setLink(href: string | null): Command {
  return (state, dispatch) => {
    const { from, to, empty } = state.selection;
    if (href === null) {
      if (!markActive(state, marks.link)) return false;
      if (dispatch) {
        const $pos = state.doc.resolve(from);
        const range = markRange($pos.parent, $pos.parentOffset, marks.link);
        const start = range ? $pos.start() + range.from : from;
        const end = range ? $pos.start() + range.to : to;
        dispatch(state.tr.removeMark(start, end, marks.link));
      }
      return true;
    }
    if (empty) return false;
    dispatch?.(state.tr.addMark(from, to, marks.link.create({ href })));
    return true;
  };
}

/** The stretch of text around `offset` (inside `parent`) that carries `type`. */
function markRange(parent: import("prosemirror-model").Node, offset: number, type: MarkType) {
  const spans: Array<{ from: number; to: number }> = [];
  parent.forEach((child, pos) => {
    if (!type.isInSet(child.marks)) return;
    const last = spans[spans.length - 1];
    if (last && last.to === pos) last.to = pos + child.nodeSize;
    else spans.push({ from: pos, to: pos + child.nodeSize });
  });
  return spans.find((s) => s.from <= offset && offset <= s.to) ?? null;
}

export function markActive(state: EditorState, type: MarkType) {
  const { from, $from, to, empty } = state.selection;
  if (empty) return Boolean(type.isInSet(state.storedMarks || $from.marks()));
  return state.doc.rangeHasMark(from, to, type);
}

export function blockActive(state: EditorState, type: NodeType, attrs?: Record<string, unknown>) {
  const { $from, to } = state.selection;
  if (state.selection instanceof NodeSelection) return state.selection.node.hasMarkup(type, attrs);
  return to <= $from.end() && $from.parent.hasMarkup(type, attrs);
}

function canInsert(state: EditorState, type: NodeType) {
  const $from = state.selection.$from;
  for (let d = $from.depth; d >= 0; d--) {
    const index = $from.index(d);
    if ($from.node(d).canReplaceWith(index, index, type)) return true;
  }
  return false;
}

/** Enter at the end of the title moves to the first block, adding one only if needed. */
export const leaveTitle: Command = (state, dispatch) => {
  const { $head, empty } = state.selection;
  if (!empty || $head.parent.type !== nodes.title || $head.parentOffset !== $head.parent.content.size) return false;
  const after = $head.after();
  const next = state.doc.nodeAt(after);
  if (dispatch) {
    const tr = state.tr;
    if (!next?.isTextblock || next.content.size > 0) tr.insert(after, nodes.paragraph.create());
    dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView());
  }
  return true;
};

export { undo, redo, lift };

export function editorKeymap(extra: Record<string, Command> = {}): Plugin[] {
  return [
    keymap({
      ...extra,
      "Mod-z": undo,
      "Shift-Mod-z": redo,
      "Mod-y": redo,
      "Mod-b": toggleStrong,
      "Mod-i": toggleEm,
      "Mod-e": toggleCode,
      "Shift-Enter": insertHardBreak,
      "Mod-Enter": insertHardBreak,
      Enter: chainCommands(leaveTitle, splitListItem(nodes.list_item)),
      Tab: sinkListItem(nodes.list_item),
      "Shift-Tab": liftListItem(nodes.list_item),
      "Mod-Alt-0": setParagraph,
      "Mod-Alt-1": setHeading(1),
      "Mod-Alt-2": setHeading(2),
      "Mod-Alt-3": setHeading(3),
      "Shift-Mod-7": wrapOrderedList,
      "Shift-Mod-8": wrapBulletList,
      "Mod-[": lift,
    }),
    keymap(baseKeymap),
  ];
}

export function editorInputRules(): Plugin {
  return inputRules({
    rules: [
      ellipsis,
      emDash,
      textblockTypeInputRule(/^(#{1,3})\s$/, nodes.heading, (m) => ({ level: m[1]!.length })),
      textblockTypeInputRule(/^```([\w-]*)\s$/, nodes.code_block, (m) => ({ language: m[1] ?? "" })),
      wrappingInputRule(/^\s*([-+*])\s$/, nodes.bullet_list),
      wrappingInputRule(
        /^(\d+)\.\s$/,
        nodes.ordered_list,
        (m) => ({ start: Number(m[1]) }),
        (m, node) => node.childCount + (node.attrs.start as number) === Number(m[1]),
      ),
      wrappingInputRule(/^\s*>\s$/, nodes.blockquote),
      wrappingInputRule(/^:::(info|warning|danger)?\s$/, nodes.callout, (m) => ({ kind: m[1] ?? "info" })),
      // "--" has already become "—" by the time the third hyphen arrives.
      new InputRule(/^(?:---|—-)$/, (state, _match, start, end) => {
        const $start = state.doc.resolve(start);
        // Only when the hyphens are the whole paragraph (the cursor is at its end).
        if ($start.parent.type !== nodes.paragraph || $start.parent.content.size !== state.doc.resolve(end).parentOffset) return null;
        // Replace the whole paragraph with a rule and a fresh paragraph, cursor inside it.
        const from = $start.before();
        const tr = state.tr.replaceWith(from, $start.after(), [nodes.horizontal_rule.create(), nodes.paragraph.create()]);
        return tr.setSelection(TextSelection.create(tr.doc, from + 2));
      }),
    ],
  });
}
