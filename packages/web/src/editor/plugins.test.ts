import { EditorState } from "prosemirror-state";
import { describe, expect, it } from "vitest";
import { kit } from "../extensions.js";
import { pasteCleanupPlugin, pendingCommentKey, pendingCommentPlugin } from "./plugins.js";

const { schema } = kit;

function stateWith(text: string) {
  const doc = schema.node("doc", null, [
    schema.node("title", null, [schema.text("T")]),
    schema.node("paragraph", null, [schema.text(text)]),
  ]);
  return EditorState.create({ doc, plugins: [pendingCommentPlugin()] });
}

describe("pendingCommentPlugin", () => {
  it("follows the commented text when someone types above it", () => {
    let state = stateWith("hello world");
    const from = 4 + "hello ".length; // title is 3 wide, the paragraph opens at 3
    state = state.apply(state.tr.setMeta(pendingCommentKey, { from, to: from + 5 }));
    state = state.apply(state.tr.insertText("Breaking: ", 4));
    const range = pendingCommentKey.getState(state)!;
    expect(state.doc.textBetween(range.from, range.to)).toBe("world");
  });

  it("forgets the range when its text is deleted", () => {
    let state = stateWith("hello world");
    state = state.apply(state.tr.setMeta(pendingCommentKey, { from: 10, to: 15 }));
    state = state.apply(state.tr.delete(9, 15));
    expect(pendingCommentKey.getState(state)).toBeNull();
  });
});

describe("pasteCleanupPlugin", () => {
  it("drops what the server cannot store and keeps the rest", () => {
    const { transformPastedText, transformPastedHTML } = pasteCleanupPlugin().props;
    expect(transformPastedText!.call({} as never, "a\0b 😀", false, null as never)).toBe("ab 😀");
    expect(transformPastedHTML!.call({} as never, "<p>a\ud83d</p>", null as never)).toBe("<p>a</p>");
  });
});
