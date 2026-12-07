import { BLOCK_GROUP, writeOnOneLine, type Extension } from "@entrelinha/schema";
import type { MarkdownSerializerState } from "prosemirror-markdown";
import type { AttributeSpec, Node as PMNode, NodeSpec } from "prosemirror-model";
import { tableNodes } from "prosemirror-tables";

const MAX_SPAN = 50;

/**
 * Table nodes from prosemirror-tables, so its editing commands work on them. Cells hold
 * paragraphs only: that keeps tables writable as Markdown and stops tables nesting.
 * The span and width attributes get validation, since the server builds documents from
 * whatever a client sends.
 */
function nodes(): Record<string, NodeSpec> {
  const specs = tableNodes({ tableGroup: BLOCK_GROUP, cellContent: "paragraph+", cellAttributes: {} });
  for (const name of ["table_cell", "table_header"] as const) {
    const attrs = specs[name].attrs as Record<string, AttributeSpec>;
    attrs.colspan = { ...attrs.colspan, validate: span("colspan") };
    attrs.rowspan = { ...attrs.rowspan, validate: span("rowspan") };
    attrs.colwidth = { ...attrs.colwidth, validate: widths };
  }
  return specs;
}

function span(what: string) {
  return (v: unknown) => {
    if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > MAX_SPAN) {
      throw new RangeError(`invalid ${what}: ${JSON.stringify(v)}`);
    }
  };
}

function widths(v: unknown) {
  if (v === null) return;
  if (!Array.isArray(v) || !v.every((w) => Number.isInteger(w) && w > 0 && w < 10000)) {
    throw new RangeError(`invalid colwidth: ${JSON.stringify(v)}`);
  }
}

/**
 * GitHub-flavoured Markdown table. Markdown has no merged cells: a cell spanning columns is
 * followed by empty cells, and row spans are lost. A table without a header row gets an
 * empty one, since Markdown requires it.
 */
function writeTable(state: MarkdownSerializerState, table: PMNode) {
  let columns = 0;
  table.forEach((row) => {
    let n = 0;
    row.forEach((cell) => (n += cell.attrs.colspan as number));
    columns = Math.max(columns, n);
  });
  const line = (cells: string[]) => "| " + cells.join(" | ") + " |";

  const first = table.firstChild;
  const hasHeader = Boolean(first && first.childCount > 0 && everyCell(first, (c) => c.type.name === "table_header"));
  if (!hasHeader) {
    state.write(line(Array.from({ length: columns }, () => "")));
    state.ensureNewLine();
    state.write(line(Array.from({ length: columns }, () => "---")));
    state.ensureNewLine();
  }

  table.forEach((row, _offset, index) => {
    state.write("|");
    let written = 0;
    row.forEach((cell) => {
      state.write(" ");
      writeOnOneLine(state, () => {
        cell.forEach((paragraph, _o, i) => {
          if (i > 0) state.text("<br>", false);
          state.renderInline(paragraph);
        });
      });
      state.write(" |");
      for (let i = 1; i < (cell.attrs.colspan as number); i++) state.write("  |");
      written += cell.attrs.colspan as number;
    });
    for (; written < columns; written++) state.write("  |");
    if (index === 0 && hasHeader) {
      state.ensureNewLine();
      state.write(line(Array.from({ length: columns }, () => "---")));
    }
    if (index < table.childCount - 1) state.ensureNewLine();
  });
  state.closeBlock(table);
}

function everyCell(row: PMNode, test: (cell: PMNode) => boolean) {
  let ok = true;
  row.forEach((cell) => (ok &&= test(cell)));
  return ok;
}

const unused = () => {
  throw new Error("table parts are written by the table writer");
};

/** The model half of tables: the server and the editor both load this. */
export const tables: Extension = {
  name: "tables",
  nodes: nodes(),
  markdown: {
    nodes: { table: writeTable, table_row: unused, table_cell: unused, table_header: unused },
    read: {
      enable: ["table"],
      tokens: {
        table: { node: "table" },
        thead: { skip: true },
        tbody: { skip: true },
        tr: { node: "table_row" },
        th: { node: "table_header", wrapInline: "paragraph" },
        td: { node: "table_cell", wrapInline: "paragraph" },
      },
    },
  },
};
