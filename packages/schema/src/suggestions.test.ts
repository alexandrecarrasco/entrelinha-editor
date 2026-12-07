import fc from "fast-check";
import type { Node as PMNode } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { describe, expect, it } from "vitest";
import {
  checkDocument,
  findSuggestionRanges,
  listSuggestions,
  resolveSuggestions,
  suggestSteps,
  type SuggestionAuthor,
} from "./index.js";
import { counter, docOf, insertText, posOf, schema } from "./test-helpers.js";

const fixedTime = () => "2026-12-06T00:00:00.000Z";
const ana = (): SuggestionAuthor => ({ authorId: "ana", now: fixedTime, newId: counter("s") });

/** Applies an edit written as a direct change, but in suggestion mode. */
function suggest(doc: PMNode, edit: (tr: Transform) => void, author = ana(), backward = false) {
  const tr = new Transform(doc);
  edit(tr);
  const result = suggestSteps(doc, tr.steps, author, { backward });
  if (!result) throw new Error("edit refused");
  checkDocument(result.transform.doc);
  return result;
}

function accept(doc: PMNode, ids?: string[]) {
  return resolveSuggestions(doc, "accept", ids && new Set(ids)).doc;
}
function reject(doc: PMNode, ids?: string[]) {
  return resolveSuggestions(doc, "reject", ids && new Set(ids)).doc;
}

describe("suggestion mode", () => {
  it("keeps inserted text and marks it as an insertion", () => {
    const doc = docOf("T", "Hello world");
    const at = posOf(doc, " world");
    const { transform, cursor } = suggest(doc, (tr) => insertText(tr, " big", at));

    const out = transform.doc;
    expect(out.textContent).toBe("THello big world");
    expect(listSuggestions(out)).toEqual([
      { id: "s1", authorId: "ana", createdAt: fixedTime(), from: at, inserted: " big", deleted: "" },
    ]);
    expect(cursor).toBe(at + 4);
  });

  it("keeps deleted text and marks it as a deletion", () => {
    const doc = docOf("T", "Hello big world");
    const from = posOf(doc, " big");
    const out = suggest(doc, (tr) => tr.delete(from, from + 4)).transform.doc;
    expect(out.textContent).toBe("THello big world");
    expect(listSuggestions(out)[0]).toMatchObject({ deleted: " big", inserted: "" });
  });

  it("records a replacement as one suggestion with both halves", () => {
    const doc = docOf("T", "Hello world");
    const from = posOf(doc, "world");
    const out = suggest(doc, (tr) => insertText(tr, "there", from, from + 5)).transform.doc;
    const [s] = listSuggestions(out);
    expect(s).toMatchObject({ deleted: "world", inserted: "there" });
    expect(accept(out).textContent).toBe("THello there");
    expect(reject(out).eq(doc)).toBe(true);
  });

  it("extends the author's own suggestion while typing", () => {
    const author = ana();
    let doc = docOf("T", "ab");
    const at = posOf(doc, "b");
    doc = suggest(doc, (tr) => insertText(tr, "x", at), author).transform.doc;
    doc = suggest(doc, (tr) => insertText(tr, "y", at + 1), author).transform.doc;
    expect(listSuggestions(doc)).toHaveLength(1);
    expect(listSuggestions(doc)[0]!.inserted).toBe("xy");
  });

  it("keeps one continuous mark while typing, even as time passes", () => {
    let t = 0;
    const author: SuggestionAuthor = { authorId: "ana", now: () => `2026-12-06T00:00:0${t++}.000Z`, newId: counter("s") };
    let doc = docOf("T", "March");
    const from = posOf(doc, "March");
    doc = suggest(doc, (tr) => insertText(tr, "A", from, from + 5), author).transform.doc;
    for (const [i, ch] of [..."pril"].entries()) {
      doc = suggest(doc, (tr) => insertText(tr, ch, from + 5 + 1 + i), author).transform.doc;
    }
    expect(findSuggestionRanges(doc).map((r) => [r.kind, doc.textBetween(r.from, r.to)])).toEqual([
      ["deletion", "March"],
      ["insertion", "April"],
    ]);
  });

  it("really deletes text the same author suggested inserting", () => {
    const author = ana();
    const original = docOf("T", "ab");
    const at = posOf(original, "b");
    const typed = suggest(original, (tr) => insertText(tr, "xyz", at), author).transform.doc;
    const out = suggest(typed, (tr) => tr.delete(at + 1, at + 2), author, true);
    expect(out.transform.doc.textContent).toBe("Taxzb");
    expect(out.cursor).toBe(at + 1);
  });

  it("marks another author's insertion as deleted instead of removing it", () => {
    const original = docOf("T", "ab");
    const at = posOf(original, "b");
    const typed = suggest(original, (tr) => insertText(tr, "xyz", at)).transform.doc;
    const bea: SuggestionAuthor = { authorId: "bea", now: fixedTime, newId: counter("b") };
    const out = suggest(typed, (tr) => tr.delete(at, at + 3), bea).transform.doc;
    expect(out.textContent).toBe("Taxyzb");
    expect(reject(out).eq(original)).toBe(true);
    expect(accept(out).textContent).toBe("Tab");
  });

  it("accepts or rejects one suggestion and leaves the others", () => {
    const author = ana();
    let doc = docOf("T", "one two");
    doc = suggest(doc, (tr) => insertText(tr, "A", posOf(doc, "one")), author).transform.doc;
    doc = suggest(doc, (tr) => insertText(tr, "B", posOf(doc, "two") + 3), author).transform.doc;
    expect(listSuggestions(doc).map((s) => s.id)).toEqual(["s1", "s2"]);

    const half = accept(doc, ["s1"]);
    expect(half.textContent).toBe("TAone twoB");
    expect(listSuggestions(half).map((s) => s.id)).toEqual(["s2"]);
    expect(reject(half).textContent).toBe("TAone two");
  });

  it("splits a paragraph directly and marks the text typed after it", () => {
    const doc = docOf("T", "ab");
    const at = posOf(doc, "b");
    const out = suggest(doc, (tr) => insertText(tr.split(at), "new", at + 2)).transform.doc;
    expect(out.childCount).toBe(3);
    expect(listSuggestions(out)[0]!.inserted).toBe("new");
  });

  it("refuses to join blocks, which it cannot track", () => {
    const doc = docOf("T", "a", "b");
    const tr = new Transform(doc);
    tr.join(posOf(doc, "b") - 1);
    expect(suggestSteps(doc, tr.steps, ana())).toBeNull();
  });

  it("refuses formatting changes but lets comments through", () => {
    const doc = docOf("T", "abc");
    const from = posOf(doc, "abc");
    const bold = new Transform(doc).addMark(from, from + 3, schema.marks.strong!.create());
    expect(suggestSteps(doc, bold.steps, ana())).toBeNull();
    const comment = new Transform(doc).addMark(from, from + 3, schema.marks.comment!.create({ thread_id: "t" }));
    expect(suggestSteps(doc, comment.steps, ana())).not.toBeNull();
  });

  it("does not let pasted deleted text arrive already deleted", () => {
    let doc = docOf("T", "abc");
    const from = posOf(doc, "b");
    doc = suggest(doc, (tr) => tr.delete(from, from + 1)).transform.doc;
    const slice = doc.slice(from, from + 1);
    const out = suggest(doc, (tr) => tr.replace(from + 2, from + 2, slice)).transform.doc;
    const marks = out.nodeAt(from + 2)!.marks.map((m) => m.type.name);
    expect(marks).toEqual(["insertion"]);
  });
});

/*
 * Property tests: random runs of text edits made in suggestion mode, by two authors.
 * Whatever happens, the document stays valid, rejecting everything restores the original,
 * and accepting a single edit gives the same text as making it directly.
 */
type Edit = { kind: "insert"; at: number; text: string; author: number } | { kind: "delete"; at: number; len: number; author: number };

const editArb: fc.Arbitrary<Edit> = fc.oneof(
  fc.record({ kind: fc.constant("insert" as const), at: fc.nat(), text: fc.string({ minLength: 1, maxLength: 4, unit: fc.constantFrom("x", "y", "z", " ") }), author: fc.nat(1) }),
  fc.record({ kind: fc.constant("delete" as const), at: fc.nat(), len: fc.integer({ min: 1, max: 6 }), author: fc.nat(1) }),
);

/** Text positions inside paragraphs (not the title), where an edit stays in one textblock. */
function textRanges(doc: PMNode) {
  const ranges: Array<{ start: number; end: number }> = [];
  doc.forEach((node, offset) => {
    if (node.type.name === "paragraph") ranges.push({ start: offset + 1, end: offset + 1 + node.content.size });
  });
  return ranges;
}

function applyEdit(doc: PMNode, edit: Edit, authors: SuggestionAuthor[], direct: boolean) {
  const ranges = textRanges(doc);
  const r = ranges[edit.at % ranges.length]!;
  const span = r.end - r.start;
  const tr = new Transform(doc);
  if (edit.kind === "insert") {
    insertText(tr, edit.text, r.start + (edit.at % (span + 1)));
  } else {
    if (span === 0) return doc;
    const from = r.start + (edit.at % span);
    tr.delete(from, Math.min(r.end, from + edit.len));
  }
  if (direct) return tr.doc;
  const result = suggestSteps(doc, tr.steps, authors[edit.author]!);
  if (!result) throw new Error("text edit refused");
  return result.transform.doc;
}

describe("suggestion mode, properties", () => {
  const original = docOf("Title", "The quick brown fox", "", "jumps over the lazy dog");

  it("stays valid and rejecting everything restores the original", () => {
    fc.assert(
      fc.property(fc.array(editArb, { maxLength: 25 }), (edits) => {
        const authors = [ana(), { authorId: "bea", now: fixedTime, newId: counter("b") }];
        let doc = original;
        for (const e of edits) {
          doc = applyEdit(doc, e, authors, false);
          checkDocument(doc);
        }
        expect(reject(doc).eq(original)).toBe(true);
        checkDocument(accept(doc));
      }),
      { numRuns: 400 },
    );
  });

  it("accepting a single edit equals making it directly", () => {
    fc.assert(
      fc.property(editArb, (edit) => {
        const suggested = applyEdit(original, edit, [ana(), ana()], false);
        const direct = applyEdit(original, edit, [], true);
        expect(accept(suggested).eq(direct)).toBe(true);
      }),
      { numRuns: 400 },
    );
  });
});
