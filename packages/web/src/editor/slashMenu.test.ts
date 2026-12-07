import { EditorState, TextSelection } from "prosemirror-state";
import { describe, expect, it } from "vitest";
import { kit } from "../extensions.js";
import { slashQuery } from "./slashMenu.js";

const { schema } = kit;

/** A document with one body block holding `text`, and the cursor `back` characters before its end. */
function stateWith(text: string, { type = "paragraph", back = 0, marks = [] as string[] } = {}) {
  const content = text ? [schema.text(text, marks.map((m) => schema.mark(m)))] : [];
  const doc = schema.node("doc", null, [schema.node("title", null, [schema.text("T")]), schema.node(type, null, content)]);
  const state = EditorState.create({ doc });
  const end = doc.content.size - 1 - back;
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, end)));
}

describe("slashQuery", () => {
  it("finds a slash alone and with a query", () => {
    expect(slashQuery(stateWith("/"))).toMatchObject({ query: "" });
    const found = slashQuery(stateWith("/Hea"))!;
    expect(found.query).toBe("hea");
    expect(found.to - found.from).toBe(4);
  });

  it("ignores a slash that is not the start of the paragraph", () => {
    expect(slashQuery(stateWith("1/2"))).toBeNull();
    expect(slashQuery(stateWith("see /docs"))).toBeNull();
  });

  it("ignores other blocks, formatted text, punctuation and a cursor that moved back", () => {
    expect(slashQuery(stateWith("/code", { type: "code_block" }))).toBeNull();
    expect(slashQuery(stateWith("/bold", { marks: ["strong"] }))).toBeNull();
    expect(slashQuery(stateWith("/usr/bin"))).toBeNull();
    expect(slashQuery(stateWith("/head", { back: 2 }))).toBeNull();
    expect(slashQuery(stateWith(""))).toBeNull();
  });
});
