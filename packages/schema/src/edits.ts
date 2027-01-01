import type { Node as PMNode } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { inlineFromMarkdown } from "./kit.js";
import { newUuid } from "./uuid.js";
import { suggestSteps, type SuggestionAuthor } from "./suggestions.js";

/** A change described by text, the way a person or an AI agent would ask for it. */
export interface TextEdit {
  /** Text to find, within one paragraph (or other text block). */
  find: string;
  /** What to put instead; empty to delete. */
  replace: string;
  /**
   * True when `replace` is Markdown (**bold**, *italic*, \`code\`, [links](https://…)): the whole
   * of `find` is then replaced by the formatted text, instead of only the words that differ.
   */
  formatted?: boolean | undefined;
}

export interface EditsResult {
  /** The suggestion steps, against the document given. */
  transform: Transform;
  /** One per edit that was found, in order. */
  suggestionIds: string[];
  /** The `find` texts that were not in the document, or could not be suggested there. */
  notFound: string[];
}

const REVIEW_MARKS = new Set(["comment", "insertion", "deletion"]);

/**
 * Turns find/replace edits into suggestions signed by `author`. Each edit becomes one
 * suggestion covering only the words that change ("words here" to "phrases here" marks
 * "words" and "phrases"), keeping the formatting of the text it replaces.
 */
export function suggestEdits(doc: PMNode, edits: readonly TextEdit[], author: SuggestionAuthor): EditsResult {
  const out = new Transform(doc);
  const suggestionIds: string[] = [];
  const notFound: string[] = [];
  const newId = author.newId ?? newUuid;

  for (const edit of edits) {
    const range = findText(out.doc, edit.find);
    if (!range) {
      notFound.push(edit.find);
      continue;
    }
    const { prefix, suffix } = edit.formatted ? { prefix: 0, suffix: 0 } : commonEnds(edit.find, edit.replace);
    const from = range.from + prefix;
    const to = range.to - suffix;
    const replacement = edit.replace.slice(prefix, edit.replace.length - suffix);
    if (from === to && !replacement) continue;

    const direct = new Transform(out.doc);
    // The formatting of the text being replaced; for a pure insertion, of the text before it.
    const $from = out.doc.resolve(from);
    const around = from < to ? ($from.nodeAfter?.marks ?? $from.marks()) : $from.marks();
    const marks = around.filter((m) => !REVIEW_MARKS.has(m.type.name));
    if (edit.formatted && replacement) direct.replaceWith(from, to, inlineFromMarkdown(out.doc.type.schema, replacement, $from.parent.type));
    else if (replacement) direct.replaceWith(from, to, out.doc.type.schema.text(replacement, marks));
    else direct.delete(from, to);

    const id = newId();
    const suggested = suggestSteps(out.doc, direct.steps, { ...author, newId: () => id });
    if (!suggested) {
      notFound.push(edit.find);
      continue;
    }
    const before = out.steps.length;
    for (const step of suggested.transform.steps) out.step(step);
    // Report the suggestions that now cover the edit: usually `id`, but an edit next to a
    // suggestion by the same author joins that one instead.
    const mapping = out.mapping.slice(before);
    const start = mapping.map(from, -1);
    const end = Math.max(start, mapping.map(to, 1));
    for (const markId of suggestionIdsIn(out.doc, start, end)) {
      if (!suggestionIds.includes(markId)) suggestionIds.push(markId);
    }
  }
  return { transform: out, suggestionIds, notFound };
}

/** The ids of the suggestions with text between `from` and `to`. */
function suggestionIdsIn(doc: PMNode, from: number, to: number): string[] {
  const ids: string[] = [];
  doc.nodesBetween(from, to, (node) => {
    for (const mark of node.marks) {
      const id = mark.attrs.suggestion_id as unknown;
      if ((mark.type.name === "insertion" || mark.type.name === "deletion") && typeof id === "string" && !ids.includes(id)) {
        ids.push(id);
      }
    }
  });
  return ids;
}

/** Finds `needle` inside one textblock; text already suggested for deletion is skipped. */
export function findText(doc: PMNode, needle: string): { from: number; to: number } | null {
  let found: { from: number; to: number } | null = null;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (!node.isTextblock) return true;
    let text = "";
    const positions: number[] = [];
    node.forEach((child, offset) => {
      if (!child.isText || child.marks.some((m) => m.type.name === "deletion")) return;
      for (let i = 0; i < child.text!.length; i++) {
        text += child.text![i];
        positions.push(pos + 1 + offset + i);
      }
    });
    for (let index = text.indexOf(needle); index >= 0 && !found; index = text.indexOf(needle, index + 1)) {
      const from = positions[index]!;
      const to = positions[index + needle.length - 1]! + 1;
      // The match must be contiguous in the document (no deleted text inside it).
      if (to - from === needle.length) found = { from, to };
    }
    return false;
  });
  return found;
}

/** A letter, digit or underscore in any script: "ç" and "é" are part of their word. */
const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{M}\p{N}_]/u.test(c);

/** The two halves of a character that takes two places in a string, such as an emoji. */
const isHighSurrogate = (c: string) => c >= "\ud800" && c <= "\udbff";
const isLowSurrogate = (c: string) => c >= "\udc00" && c <= "\udfff";

/** Lengths of the start and end two strings share, without overlapping. */
export function commonEnds(a: string, b: string) {
  const max = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < max && a[prefix] === b[prefix]) prefix++;
  // Never cut a character in two: similar emoji share the first half of their encoding.
  if (prefix > 0 && isHighSurrogate(a[prefix - 1]!)) prefix--;
  // Keep whole words together: back up to the start of the word the change is in.
  while (prefix > 0 && isWordChar(a[prefix - 1]) && (isWordChar(a[prefix]) || isWordChar(b[prefix]))) prefix--;
  let suffix = 0;
  while (suffix < max - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  if (suffix > 0 && isLowSurrogate(a[a.length - suffix]!)) suffix--;
  while (
    suffix > 0 &&
    isWordChar(a[a.length - suffix]) &&
    (isWordChar(a[a.length - 1 - suffix]) || isWordChar(b[b.length - 1 - suffix]))
  )
    suffix--;
  return { prefix, suffix };
}
