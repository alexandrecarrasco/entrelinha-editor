import type { EditorExtension, ToolbarIcon, ToolbarItem } from "@entrelinha/schema";
import { keymap } from "prosemirror-keymap";
import type { Schema } from "prosemirror-model";
import type { Command, EditorState } from "prosemirror-state";
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  deleteTable,
  goToNextCell,
  isInTable,
  tableEditing,
} from "prosemirror-tables";
import { tables } from "./index.js";

/** Inserts a table with a header row where the cursor is. Not inside another table. */
export function insertTable(rows = 3, columns = 3): Command {
  return (state, dispatch) => {
    if (isInTable(state) || !canInsert(state)) return false;
    const { table, table_row, table_header, table_cell, paragraph } = state.schema.nodes;
    const row = (cell: typeof table_cell) =>
      table_row!.create(null, Array.from({ length: columns }, () => cell!.create(null, paragraph!.create())));
    const node = table!.create(null, [row(table_header), ...Array.from({ length: rows - 1 }, () => row(table_cell))]);
    dispatch?.(state.tr.replaceSelectionWith(node).scrollIntoView());
    return true;
  };
}

function canInsert(state: EditorState) {
  const type = state.schema.nodes.table!;
  const $from = state.selection.$from;
  for (let d = $from.depth; d >= 0; d--) {
    const index = $from.index(d);
    if ($from.node(d).canReplaceWith(index, index, type)) return true;
  }
  return false;
}

/*
 * Icons on Lucide's 24×24 grid. "table" and "trash-2" are Lucide's (ISC licence,
 * https://lucide.dev); the row and column ones are drawn in the same style.
 */
const ICONS = {
  table: [
    ["path", { d: "M12 3v18" }],
    ["rect", { width: 18, height: 18, x: 3, y: 3, rx: 2 }],
    ["path", { d: "M3 9h18" }],
    ["path", { d: "M3 15h18" }],
  ],
  rowAbove: [
    ["rect", { width: 18, height: 10, x: 3, y: 11, rx: 2 }],
    ["path", { d: "M3 16h18" }],
    ["path", { d: "M12 3v6" }],
    ["path", { d: "M9 6h6" }],
  ],
  rowBelow: [
    ["rect", { width: 18, height: 10, x: 3, y: 3, rx: 2 }],
    ["path", { d: "M3 8h18" }],
    ["path", { d: "M12 15v6" }],
    ["path", { d: "M9 18h6" }],
  ],
  columnLeft: [
    ["rect", { width: 10, height: 18, x: 11, y: 3, rx: 2 }],
    ["path", { d: "M16 3v18" }],
    ["path", { d: "M3 12h6" }],
    ["path", { d: "M6 9v6" }],
  ],
  columnRight: [
    ["rect", { width: 10, height: 18, x: 3, y: 3, rx: 2 }],
    ["path", { d: "M8 3v18" }],
    ["path", { d: "M15 12h6" }],
    ["path", { d: "M18 9v6" }],
  ],
  deleteRow: [
    ["rect", { width: 18, height: 8, x: 3, y: 8, rx: 2 }],
    ["path", { d: "M9 12h6" }],
  ],
  deleteColumn: [
    ["rect", { width: 8, height: 18, x: 8, y: 3, rx: 2 }],
    ["path", { d: "M10 12h4" }],
  ],
  trash: [
    ["path", { d: "M3 6h18" }],
    ["path", { d: "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" }],
    ["path", { d: "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" }],
    ["line", { x1: 10, x2: 10, y1: 11, y2: 17 }],
    ["line", { x1: 14, x2: 14, y1: 11, y2: 17 }],
  ],
} satisfies Record<string, ToolbarIcon>;

function toolbar(): ToolbarItem[] {
  const inTable = (run: Command, key: string, label: string, icon: ToolbarIcon): ToolbarItem => ({
    key,
    label,
    title: label,
    icon,
    run,
    menu: "Table",
    hideWhenUnavailable: true,
  });
  return [
    { key: "table", label: "Table", title: "Insert table", icon: ICONS.table, run: insertTable() },
    inTable(addRowBefore, "table-row-add-above", "Add row above", ICONS.rowAbove),
    inTable(addRowAfter, "table-row-add", "Add row below", ICONS.rowBelow),
    inTable(addColumnBefore, "table-column-add-left", "Add column to the left", ICONS.columnLeft),
    inTable(addColumnAfter, "table-column-add", "Add column to the right", ICONS.columnRight),
    inTable(deleteRow, "table-row-delete", "Delete row", ICONS.deleteRow),
    inTable(deleteColumn, "table-column-delete", "Delete column", ICONS.deleteColumn),
    inTable(deleteTable, "table-delete", "Delete table", ICONS.trash),
  ];
}

/** The editor half of tables: cell selection, Tab between cells, toolbar buttons. */
export const tablesEditor: EditorExtension = {
  extension: tables,
  plugins: (_schema: Schema) => [
    tableEditing(),
    keymap({ Tab: goToNextCell(1), "Shift-Tab": goToNextCell(-1) }),
  ],
  toolbar,
};
