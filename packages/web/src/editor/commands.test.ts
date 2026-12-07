import { kit } from "../extensions.js";
import { EditorState, TextSelection } from "prosemirror-state";
import { describe, expect, it } from "vitest";
const { schema } = kit;
const createEmptyDoc = (title: string) => kit.createEmptyDoc(title);

import { codeFenceEnter, insertHorizontalRule, leaveTitle, markActive, setHeading, setLink, wrapCallout } from "./commands.js";

function stateAt(doc = createEmptyDoc("Title"), pos?: number) {
  const state = EditorState.create({ doc });
  return pos === undefined ? state : state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
}

function run(state: EditorState, command: (s: EditorState, d: (tr: import("prosemirror-state").Transaction) => void) => boolean) {
  let next = state;
  const ok = command(state, (tr) => (next = state.apply(tr)));
  return { ok, state: next };
}

describe("leaveTitle", () => {
  it("moves into the empty first paragraph instead of adding another", () => {
    const state = stateAt(createEmptyDoc("Title"), 6); // end of "Title"
    const { ok, state: next } = run(state, leaveTitle);
    expect(ok).toBe(true);
    expect(next.doc.childCount).toBe(2);
    expect(next.selection.$head.parent.type.name).toBe("paragraph");
  });

  it("adds a paragraph when the first block has text", () => {
    const doc = schema.node("doc", null, [schema.node("title", null, [schema.text("T")]), schema.node("paragraph", null, [schema.text("body")])]);
    const { state } = run(stateAt(doc, 2), leaveTitle);
    expect(state.doc.childCount).toBe(3);
    expect(state.doc.child(1).content.size).toBe(0);
    expect(state.selection.$head.parent).toBe(state.doc.child(1));
  });

  it("does nothing in the middle of the title", () => {
    expect(leaveTitle(stateAt(createEmptyDoc("Title"), 3))).toBe(false);
  });
});

describe("block commands", () => {
  it("cannot turn the title into a heading or wrap it", () => {
    const state = stateAt(createEmptyDoc("Title"), 2);
    expect(setHeading(2)(state)).toBe(false);
    expect(wrapCallout()(state)).toBe(false);
  });

  it("wraps a paragraph in a callout and inserts a rule", () => {
    const state = stateAt(createEmptyDoc("Title"), 8);
    const wrapped = run(state, wrapCallout("warning")).state;
    expect(wrapped.doc.child(1).type.name).toBe("callout");
    expect(wrapped.doc.child(1).attrs.kind).toBe("warning");
    expect(run(state, insertHorizontalRule).state.doc.child(1).type.name).toBe("horizontal_rule");
  });
});

describe("setLink", () => {
  const doc = schema.node("doc", null, [schema.node("title"), schema.node("paragraph", null, [schema.text("click here")])]);
  const selectHere = () => {
    const state = EditorState.create({ doc });
    return state.apply(state.tr.setSelection(TextSelection.create(state.doc, 9, 13)));
  };

  it("links the selection and removes the link again", () => {
    const linked = run(selectHere(), setLink("https://example.org")).state;
    expect(markActive(linked, "link")).toBe(true);
    const cursorInLink = linked.apply(linked.tr.setSelection(TextSelection.create(linked.doc, 11)));
    const unlinked = run(cursorInLink, setLink(null)).state;
    expect(unlinked.doc.rangeHasMark(3, 13, schema.marks.link!)).toBe(false);
  });

  it("refuses unsafe link targets", () => {
    expect(() => run(selectHere(), setLink("javascript:alert(1)"))).toThrow();
  });
});

describe("codeFenceEnter", () => {
  const withParagraph = (text: string) => {
    const doc = schema.node("doc", null, [
      schema.node("title", null, [schema.text("T")]),
      schema.node("paragraph", null, text ? [schema.text(text)] : []),
    ]);
    return stateAt(doc, 4 + text.length);
  };

  it("turns a paragraph that is only a fence into a code block, keeping the language", () => {
    const { ok, state } = run(withParagraph("```ts"), codeFenceEnter);
    expect(ok).toBe(true);
    const block = state.doc.child(1);
    expect(block.type.name).toBe("code_block");
    expect(block.attrs.language).toBe("ts");
    expect(block.content.size).toBe(0);
    expect(state.selection.$head.parent).toBe(block);
  });

  it("leaves other paragraphs to the normal Enter", () => {
    expect(run(withParagraph("see ```"), codeFenceEnter).ok).toBe(false);
    expect(run(withParagraph("plain"), codeFenceEnter).ok).toBe(false);
  });
});
