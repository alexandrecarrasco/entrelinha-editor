import type { Node as PMNode } from "prosemirror-model";
import type { Transform } from "prosemirror-transform";
import { createKit } from "./kit.js";

/** The core kit, with no extensions. */
export const kit = createKit();
export const schema = kit.schema;
export const docFromJSON = (json: unknown) => kit.docFromJSON(json);
export const createEmptyDoc = (title?: string) => kit.createEmptyDoc(title);

/** Builds a document from a title and paragraph texts. */
export function docOf(title: string, ...paragraphs: string[]): PMNode {
  return schema.node("doc", null, [
    schema.node("title", null, title ? [schema.text(title)] : []),
    ...paragraphs.map((p) => schema.node("paragraph", null, p ? [schema.text(p)] : [])),
  ]);
}

/** Position of the first occurrence of `text` (start of it) in the document. */
export function posOf(doc: PMNode, text: string): number {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.isText) {
      const i = node.text!.indexOf(text);
      if (i >= 0) found = pos + i;
    }
    return true;
  });
  if (found < 0) throw new Error(`"${text}" not in document`);
  return found;
}

export function counter(prefix: string) {
  let n = 0;
  return () => `${prefix}${++n}`;
}

export function everyBlockJSON() {
  const p = (text: string, marks?: unknown[]) => ({
    type: "paragraph",
    content: [{ type: "text", text, ...(marks ? { marks } : {}) }],
  });
  return {
    type: "doc",
    content: [
      { type: "title", content: [{ type: "text", text: "Every block" }] },
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Section" }] },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "bold", marks: [{ type: "strong" }] },
          { type: "text", text: " and " },
          { type: "text", text: "link", marks: [{ type: "link", attrs: { href: "https://example.org" } }] },
          { type: "hard_break" },
          { type: "text", text: "code", marks: [{ type: "code" }] },
        ],
      },
      { type: "bullet_list", content: [{ type: "list_item", content: [p("one")] }, { type: "list_item", content: [p("two")] }] },
      { type: "ordered_list", attrs: { start: 3 }, content: [{ type: "list_item", content: [p("three")] }] },
      { type: "blockquote", content: [p("quoted", [{ type: "em" }])] },
      { type: "code_block", attrs: { language: "ts" }, content: [{ type: "text", text: "const x = 1;" }] },
      { type: "callout", attrs: { kind: "warning" }, content: [p("careful")] },
      { type: "image", attrs: { asset_id: "abc", alt: "A cat", caption: "The cat" } },
      { type: "horizontal_rule" },
      p("end"),
    ],
  };
}

/** Transform has no insertText (Transaction does); same behaviour for plain text. */
export function insertText(tr: Transform, text: string, from: number, to = from): Transform {
  return tr.replaceWith(from, to, tr.doc.type.schema.text(text, tr.doc.resolve(from).marks()));
}
