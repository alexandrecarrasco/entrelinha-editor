import type { CalloutKind } from "@entrelinha/schema";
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
import type { MarkType, NodeType, Schema } from "prosemirror-model";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "prosemirror-schema-list";
import { NodeSelection, TextSelection, type Command, type EditorState, type Plugin } from "prosemirror-state";

/*
 * Commands look node and mark types up by name in the state's own schema when they run.
 * The schema comes from the installation's kit (core plus extensions), not from a global.
 */
const nodeType = (schema: Schema, name: string): NodeType => schema.nodes[name]!;
const markType = (schema: Schema, name: string): MarkType => schema.marks[name]!;

/** A command made from node or mark types, built for the schema of the state it runs on. */
function lazy(make: (schema: Schema) => Command): Command {
  return (state, dispatch, view) => make(state.schema)(state, dispatch, view);
}

export const toggleStrong = lazy((s) => toggleMark(markType(s, "strong")));
export const toggleEm = lazy((s) => toggleMark(markType(s, "em")));
export const toggleCode = lazy((s) => toggleMark(markType(s, "code")));

export function setHeading(level: 1 | 2 | 3): Command {
  return lazy((s) => setBlockType(nodeType(s, "heading"), { level }));
}
export const setParagraph = lazy((s) => setBlockType(nodeType(s, "paragraph")));
export const setCodeBlock = lazy((s) => setBlockType(nodeType(s, "code_block")));
export const wrapBulletList = lazy((s) => wrapInList(nodeType(s, "bullet_list")));
export const wrapOrderedList = lazy((s) => wrapInList(nodeType(s, "ordered_list")));
export const wrapBlockquote = lazy((s) => wrapIn(nodeType(s, "blockquote")));

export function wrapCallout(kind: CalloutKind = "info"): Command {
  return lazy((s) => wrapIn(nodeType(s, "callout"), { kind }));
}

export const insertHorizontalRule: Command = (state, dispatch) => {
  const rule = nodeType(state.schema, "horizontal_rule");
  if (!canInsert(state, rule)) return false;
  dispatch?.(state.tr.replaceSelectionWith(rule.create()).scrollIntoView());
  return true;
};

export function insertImage(assetId: string, alt = ""): Command {
  return (state, dispatch) => {
    const image = nodeType(state.schema, "image");
    if (!canInsert(state, image)) return false;
    dispatch?.(state.tr.replaceSelectionWith(image.create({ asset_id: assetId, alt })).scrollIntoView());
    return true;
  };
}

const insertHardBreak: Command = chainCommands(exitCode, (state, dispatch) => {
  dispatch?.(state.tr.replaceSelectionWith(nodeType(state.schema, "hard_break").create()).scrollIntoView());
  return true;
});

/** Adds a link to the selection, or removes the link the cursor is in. */
export function setLink(href: string | null): Command {
  return (state, dispatch) => {
    const { from, to, empty } = state.selection;
    const link = markType(state.schema, "link");
    if (href === null) {
      if (!markActive(state, "link")) return false;
      if (dispatch) {
        const $pos = state.doc.resolve(from);
        const range = markRange($pos.parent, $pos.parentOffset, link);
        const start = range ? $pos.start() + range.from : from;
        const end = range ? $pos.start() + range.to : to;
        dispatch(state.tr.removeMark(start, end, link));
      }
      return true;
    }
    if (empty) return false;
    dispatch?.(state.tr.addMark(from, to, link.create({ href })));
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

export function markActive(state: EditorState, name: string) {
  const type = state.schema.marks[name];
  if (!type) return false;
  const { from, $from, to, empty } = state.selection;
  if (empty) return Boolean(type.isInSet(state.storedMarks || $from.marks()));
  return state.doc.rangeHasMark(from, to, type);
}

export function blockActive(state: EditorState, name: string, attrs?: Record<string, unknown>) {
  const type = state.schema.nodes[name];
  if (!type) return false;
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
  if (!empty || $head.parent.type.name !== "title" || $head.parentOffset !== $head.parent.content.size) return false;
  const after = $head.after();
  const next = state.doc.nodeAt(after);
  if (dispatch) {
    const tr = state.tr;
    if (!next?.isTextblock || next.content.size > 0) tr.insert(after, nodeType(state.schema, "paragraph").create());
    dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView());
  }
  return true;
};

/** Enter after ``` (or ```language) alone in a paragraph turns it into a code block. */
export const codeFenceEnter: Command = (state, dispatch) => {
  const { $head, empty } = state.selection;
  const block = $head.parent;
  if (!empty || block.type.name !== "paragraph" || $head.parentOffset !== block.content.size) return false;
  const match = /^```([\w-]{0,40})$/.exec(block.textContent);
  if (!match || block.childCount !== 1) return false;
  const type = nodeType(state.schema, "code_block");
  const start = $head.before();
  if (!$head.node(-1).canReplaceWith($head.index(-1), $head.indexAfter(-1), type)) return false;
  if (dispatch) {
    const tr = state.tr.replaceWith(start, $head.after(), type.create({ language: match[1] ?? "" }));
    dispatch(tr.setSelection(TextSelection.create(tr.doc, start + 1)).scrollIntoView());
  }
  return true;
};

export { undo, redo, lift };

export function editorKeymap(schema: Schema, extra: Record<string, Command> = {}): Plugin[] {
  const listItem = nodeType(schema, "list_item");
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
      Enter: chainCommands(leaveTitle, codeFenceEnter, splitListItem(listItem)),
      Tab: sinkListItem(listItem),
      "Shift-Tab": liftListItem(listItem),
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

export function editorInputRules(schema: Schema): Plugin {
  const t = (name: string) => nodeType(schema, name);
  return inputRules({
    rules: [
      ellipsis,
      emDash,
      textblockTypeInputRule(/^(#{1,3})\s$/, t("heading"), (m) => ({ level: m[1]!.length })),
      textblockTypeInputRule(/^```([\w-]*)\s$/, t("code_block"), (m) => ({ language: m[1] ?? "" })),
      wrappingInputRule(/^\s*([-+*])\s$/, t("bullet_list")),
      wrappingInputRule(
        /^(\d+)\.\s$/,
        t("ordered_list"),
        (m) => ({ start: Number(m[1]) }),
        (m, node) => node.childCount + (node.attrs.start as number) === Number(m[1]),
      ),
      wrappingInputRule(/^\s*>\s$/, t("blockquote")),
      wrappingInputRule(/^:::(info|warning|danger)?\s$/, t("callout"), (m) => ({ kind: m[1] ?? "info" })),
      // "--" has already become "—" by the time the third hyphen arrives.
      new InputRule(/^(?:---|—-)$/, (state, _match, start, end) => {
        const $start = state.doc.resolve(start);
        // Only when the hyphens are the whole paragraph (the cursor is at its end).
        if ($start.parent.type.name !== "paragraph" || $start.parent.content.size !== state.doc.resolve(end).parentOffset) return null;
        // Replace the whole paragraph with a rule and a fresh paragraph, cursor inside it.
        const from = $start.before();
        const tr = state.tr.replaceWith(from, $start.after(), [t("horizontal_rule").create(), t("paragraph").create()]);
        return tr.setSelection(TextSelection.create(tr.doc, from + 2));
      }),
    ],
  });
}
