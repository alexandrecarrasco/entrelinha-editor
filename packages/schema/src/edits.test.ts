import { describe, expect, it } from "vitest";
import { commonEnds, findText, suggestEdits } from "./edits.js";
import { listSuggestions, resolveSuggestions } from "./suggestions.js";
import { schema } from "./test-helpers.js";

const narrowed = (a: string, b: string) => {
  const { prefix, suffix } = commonEnds(a, b);
  return [a.slice(prefix, a.length - suffix), b.slice(prefix, b.length - suffix)];
};

describe("commonEnds", () => {
  it("keeps words with accented letters whole", () => {
    // "coração" to "corações": the whole word changes, not only what follows the "ç".
    expect(commonEnds("o coração bate", "o corações bate")).toEqual({ prefix: 2, suffix: 5 });
    expect(commonEnds("é fácil", "é difícil")).toEqual({ prefix: 2, suffix: 0 });
  });

  it("narrows a replacement to the words that change", () => {
    expect(narrowed("words here", "phrases here")).toEqual(["words", "phrases"]);
    expect(narrowed("the cat sat", "the dog sat")).toEqual(["cat", "dog"]);
    expect(narrowed("teh end", "the end")).toEqual(["teh", "the"]);
  });

  it("never cuts an emoji in two", () => {
    // These pairs share the first half, or the second, of their encoding.
    expect(narrowed("so 😀 good", "so 😁 good")).toEqual(["😀", "😁"]);
    expect(narrowed("😀", "\u{1fa00}")).toEqual(["😀", "\u{1fa00}"]);
    expect(narrowed("😁😀", "😀")).toEqual(["😁", ""]);
  });

  it("keeps whole words when they share letters", () => {
    expect(narrowed("colour", "color")).toEqual(["colour", "color"]);
    expect(narrowed("running fast", "runs fast")).toEqual(["running", "runs"]);
  });

  it("handles pure insertions and deletions", () => {
    expect(narrowed("a b", "a new b")).toEqual(["", "new "]);
    expect(narrowed("a old b", "a b")).toEqual(["old ", ""]);
    expect(narrowed("same", "same")).toEqual(["", ""]);
  });
});

describe("suggestEdits", () => {
  // "We ship in **March**. Then rest."
  const doc = schema.node("doc", null, [
    schema.node("title", null, [schema.text("T")]),
    schema.node("paragraph", null, [
      schema.text("We ship in "),
      schema.text("March", [schema.marks.strong!.create()]),
      schema.text(". Then rest."),
    ]),
  ]);
  let n = 0;
  const result = suggestEdits(
    doc,
    [
      { find: "in March", replace: "in April" },
      { find: " Then rest.", replace: "" },
      { find: "not there", replace: "x" },
    ],
    { authorId: "agent", newId: () => `s${++n}` },
  );
  const suggested = result.transform.doc;

  it("makes one suggestion per edit found, covering only what changes", () => {
    expect(result.suggestionIds).toEqual(["s1", "s2"]);
    expect(result.notFound).toEqual(["not there"]);
    expect(listSuggestions(suggested).map((s) => [s.authorId, s.deleted, s.inserted])).toEqual([
      ["agent", "March", "April"],
      ["agent", " Then rest.", ""],
    ]);
  });

  it("keeps the formatting of the replaced text, and rejecting restores the original", () => {
    const accepted = resolveSuggestions(suggested, "accept").doc;
    expect(accepted.textContent).toBe("TWe ship in April.");
    let april = false;
    accepted.descendants((node) => {
      if (node.text === "April") april = node.marks.some((m) => m.type.name === "strong");
    });
    expect(april).toBe(true);
    expect(resolveSuggestions(suggested, "reject").doc.eq(doc)).toBe(true);
  });

  it("finds a later match when the first one has suggested-deleted text inside it", () => {
    const deleted = schema.marks.deletion!.create({ suggestion_id: "d", author_id: "a", created_at: "2026-01-01T00:00:00Z" });
    const mixed = schema.node("doc", null, [
      schema.node("title", null, [schema.text("T")]),
      schema.node("paragraph", null, [schema.text("ab"), schema.text("X", [deleted]), schema.text("c, abc")]),
    ]);
    const range = findText(mixed, "abc")!;
    expect(mixed.textBetween(range.from, range.to)).toBe("abc");
    expect(range.from).toBeGreaterThan(posOfComma(mixed));
  });

  it("reports only suggestion ids that are in the document", () => {
    let k = 0;
    const joined = suggestEdits(
      doc,
      [
        { find: "We ship", replace: "We will ship" },
        { find: "We will ship", replace: "We will now ship" },
      ],
      { authorId: "agent", newId: () => `j${++k}` },
    );
    const inDoc = new Set(listSuggestions(joined.transform.doc).map((s) => s.id));
    expect(listSuggestions(joined.transform.doc).map((s) => s.inserted)).toEqual(["will now "]); // joined into one
    expect(joined.suggestionIds).toEqual(["j1"]);
    for (const id of joined.suggestionIds) expect(inDoc.has(id)).toBe(true);
  });
});

function posOfComma(doc: import("prosemirror-model").Node) {
  let at = -1;
  doc.descendants((node, pos) => {
    if (node.isText && node.text!.includes(",")) at = pos + node.text!.indexOf(",");
  });
  return at;
}
