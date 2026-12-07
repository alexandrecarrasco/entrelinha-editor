import { checkDocument, createKit, listSuggestions, resolveSuggestions, suggestSteps, toMarkdown } from "@entrelinha/schema";
import { EditorState, TextSelection } from "prosemirror-state";
import { Transform } from "prosemirror-transform";
import { describe, expect, it } from "vitest";
import { insertTable } from "./editor.js";
import { tables } from "./index.js";

const kit = createKit([tables]);
const { schema } = kit;

const cell = (type: "table_cell" | "table_header", ...texts: string[]) => ({
  type,
  content: texts.map((t) => ({ type: "paragraph", content: t ? [{ type: "text", text: t }] : [] })),
});
const row = (...cells: object[]) => ({ type: "table_row", content: cells });
const docWith = (...blocks: object[]) => ({
  type: "doc",
  content: [{ type: "title", content: [{ type: "text", text: "T" }] }, ...blocks],
});

describe("tables extension", () => {
  it("writes a GitHub-flavoured Markdown table, escaping pipes and joining paragraphs", () => {
    const doc = kit.docFromJSON(
      docWith({
        type: "table",
        content: [
          row(cell("table_header", "Name"), cell("table_header", "Notes")),
          row(cell("table_cell", "a|b"), cell("table_cell", "one", "two")),
        ],
      }),
    );
    expect(toMarkdown(doc)).toBe("# T\n\n| Name | Notes |\n| --- | --- |\n| a\\|b | one<br>two |");
  });

  it("adds an empty header when the first row has none", () => {
    const doc = kit.docFromJSON(docWith({ type: "table", content: [row(cell("table_cell", "x"))] }));
    expect(toMarkdown(doc)).toBe("# T\n\n|  |\n| --- |\n| x |");
  });

  it("refuses tables in cells, bad spans and missing cells' paragraphs", () => {
    const inner = { type: "table", content: [row(cell("table_cell", "x"))] };
    expect(() => kit.docFromJSON(docWith({ type: "table", content: [row({ type: "table_cell", content: [inner] })] }))).toThrow();
    expect(() =>
      kit.docFromJSON(docWith({ type: "table", content: [row({ ...cell("table_cell", "x"), attrs: { colspan: 1000 } })] })),
    ).toThrow("colspan");
    expect(() => kit.docFromJSON(docWith({ type: "table", content: [row({ type: "table_cell", content: [] })] }))).toThrow();
  });

  it("inserts a table with a header row, but not inside the title or another table", () => {
    const base = kit.createEmptyDoc("T");
    let state = EditorState.create({ doc: base, selection: TextSelection.create(base, 4) });
    insertTable(2, 2)(state, (tr) => (state = state.apply(tr)));
    const table = state.doc.child(1);
    expect(table.type.name).toBe("table");
    expect(table.firstChild!.firstChild!.type.name).toBe("table_header");
    checkDocument(state.doc);
    expect(insertTable()(state)).toBe(false); // the cursor is now in the table

    const inTitle = EditorState.create({ doc: base, selection: TextSelection.create(base, 1) });
    expect(insertTable()(inTitle)).toBe(false);
  });

  it("lets someone suggest text in a cell, and rejecting it restores the table", () => {
    const doc = kit.docFromJSON(
      docWith({ type: "table", content: [row(cell("table_header", "Item")), row(cell("table_cell", "milk"))] }),
    );
    let at = -1;
    doc.descendants((n, pos) => {
      if (n.isText && n.text === "milk") at = pos + 4;
    });
    const typed = new Transform(doc).insert(at, schema.text(" and eggs")).steps;
    const result = suggestSteps(doc, typed, { authorId: "ana" });
    expect(result).not.toBeNull();
    const suggested = result!.transform.doc;
    expect(listSuggestions(suggested)[0]!.inserted).toBe(" and eggs");
    const rejected = resolveSuggestions(suggested, "reject").doc;
    expect(rejected.eq(doc)).toBe(true);
  });
});

describe("tables from Markdown", () => {
  it("reads a table back as it was written", async () => {
    const { createKit, fromMarkdown, toMarkdown, checkDocument, suggestContent, listSuggestions } = await import("@entrelinha/schema");
    const kit = createKit([tables]);
    const markdown = "| Setting | Default |\n| --- | --- |\n| `PORT` | **8080** |\n| Two<br>lines |  |";
    const [table] = fromMarkdown(kit.schema, markdown);
    expect(table!.type.name).toBe("table");
    expect(table!.childCount).toBe(3);
    expect(table!.firstChild!.firstChild!.type.name).toBe("table_header");
    const doc = kit.schema.node("doc", null, [kit.schema.node("title"), table!]);
    checkDocument(doc);
    expect(toMarkdown(doc)).toBe(`# \n\n${markdown.replace("| --- | --- |", "| --- | --- |")}`);

    const suggested = suggestContent(kit.createEmptyDoc("T"), markdown, {}, { authorId: "agent" }).transform.doc;
    checkDocument(suggested);
    expect(listSuggestions(suggested)[0]!.inserted).toContain("PORT");
  });
});
