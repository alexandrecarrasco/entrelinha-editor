import type { EditorExtension, ToolbarItem } from "@entrelinha/schema";
import { keymap } from "prosemirror-keymap";
import type { Schema } from "prosemirror-model";
import type { Command, EditorState } from "prosemirror-state";
import {
  addColumnAfter,
  addRowAfter,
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

function toolbar(): ToolbarItem[] {
  const inTable = (run: Command, key: string, label: string, title: string): ToolbarItem => ({
    key,
    label,
    title,
    run,
    hideWhenUnavailable: true,
  });
  return [
    { key: "table", label: "▦", title: "Insert table", run: insertTable() },
    inTable(addRowAfter, "table-row-add", "+row", "Add row below"),
    inTable(addColumnAfter, "table-column-add", "+col", "Add column to the right"),
    inTable(deleteRow, "table-row-delete", "−row", "Delete row"),
    inTable(deleteColumn, "table-column-delete", "−col", "Delete column"),
    inTable(deleteTable, "table-delete", "✕table", "Delete table"),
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
