import { tables } from "@entrelinha/ext-tables";
import {
  createKit,
  listSuggestions,
  resolveSuggestions,
  suggestEdits,
  toMarkdown,
  type Extension,
  type Node,
  type TextEdit,
} from "@entrelinha/schema";

/**
 * An extension written here, outside entrelinha: a "highlight" mark, written ==like this==
 * in Markdown. This is all a new mark needs.
 */
export const highlight: Extension = {
  name: "highlight",
  marks: {
    highlight: {
      parseDOM: [{ tag: "mark" }],
      toDOM: () => ["mark", 0],
    },
  },
  markdown: { marks: { highlight: { open: "==", close: "==", mixable: true } } },
};

/** The document model for this program: entrelinha's core, its tables, and our highlight. */
export const kit = createKit([tables, highlight]);

/** A stand-in for an AI agent: it proposes edits as find/replace pairs, like the HTTP API takes. */
export function proofreader(doc: Node): TextEdit[] {
  const edits: TextEdit[] = [];
  const text = doc.textContent;
  for (const [wrong, right] of [
    ["teh", "the"],
    ["recieve", "receive"],
    ["very very", "very"],
  ] as const) {
    // One edit per occurrence: each edit takes the first match not already suggested away.
    const count = text.split(wrong).length - 1;
    for (let i = 0; i < count; i++) edits.push({ find: wrong, replace: right });
  }
  return edits;
}

export interface Review {
  /** The document with the agent's edits as suggestions. */
  suggested: Node;
  /** The same, accepting only the suggestions `keep` approves. */
  decided: Node;
  notFound: string[];
}

/** Runs the agent over `doc`, then lets `keep` decide on each suggestion by what it removes and adds. */
export function review(doc: Node, keep: (deleted: string, inserted: string) => boolean): Review {
  const { transform, notFound } = suggestEdits(doc, proofreader(doc), { authorId: "proofreader" });
  const suggested = transform.doc;
  const accepted = new Set(listSuggestions(suggested).filter((s) => keep(s.deleted, s.inserted)).map((s) => s.id));
  const afterAccept = resolveSuggestions(suggested, "accept", accepted).doc;
  const decided = resolveSuggestions(afterAccept, "reject").doc;
  return { suggested, decided, notFound };
}

export { toMarkdown };
