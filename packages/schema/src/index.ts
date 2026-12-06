import { Schema } from "prosemirror-model";

/**
 * The document schema shared by the editor and the server.
 *
 * Phase 1 holds only the skeleton every document needs: one title, then
 * paragraphs. Phase 2 adds the remaining nodes and marks from the plan.
 */
export const schema = new Schema({
  nodes: {
    doc: { content: "title block+" },
    title: {
      content: "text*",
      marks: "",
      defining: true,
      parseDOM: [{ tag: "h1" }],
      toDOM: () => ["h1", { class: "doc-title" }, 0],
    },
    paragraph: {
      group: "block",
      content: "inline*",
      parseDOM: [{ tag: "p" }],
      toDOM: () => ["p", 0],
    },
    text: { group: "inline" },
  },
});

/** An empty document: a blank title and one blank paragraph. */
export function createEmptyDoc() {
  return schema.node("doc", null, [
    schema.node("title"),
    schema.node("paragraph"),
  ]);
}
