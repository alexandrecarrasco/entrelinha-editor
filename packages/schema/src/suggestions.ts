import { newUuid } from "./uuid.js";
import type { Mark, Node as PMNode } from "prosemirror-model";
import {
  AddMarkStep,
  Mapping,
  RemoveMarkStep,
  ReplaceStep,
  Transform,
  type Step,
} from "prosemirror-transform";

/*
 * Suggestion mode.
 *
 * An edit made in suggestion mode never changes the reviewed text directly:
 *   - inserted text is kept and carries an `insertion` mark;
 *   - deleted text stays in the document and carries a `deletion` mark;
 *   - deleting text the same author suggested inserting removes it for real.
 *
 * Accepting an insertion removes its mark; rejecting it deletes the text.
 * Accepting a deletion deletes the text; rejecting it removes the mark.
 *
 * What is not tracked (MVP limits):
 *   - structural changes: splitting or joining blocks, wrapping, lifting, changing a block's type.
 *     Splits made while inserting go in directly; joins and block changes are refused.
 *   - formatting changes (bold, links...). Comment marks pass through unchanged.
 *   - deleting a whole image or rule; only text can be marked as deleted.
 */

export type SuggestionKind = "insertion" | "deletion";

export interface SuggestionAuthor {
  authorId: string;
  /** ISO timestamp; injectable for tests. */
  now?: () => string;
  /** New suggestion id; injectable for tests. */
  newId?: () => string;
}

export interface SuggestOptions {
  /**
   * True when a pure deletion was made backwards (Backspace): the cursor then lands before
   * the deleted text instead of after it.
   */
  backward?: boolean;
}

export interface SuggestResult {
  /** Steps that turn the original document into the suggested one. */
  transform: Transform;
  /** Where the cursor should go in the new document, when the edit implies one. */
  cursor: number | null;
}

/**
 * Rewrites the steps of an edit into a suggestion against `doc`.
 * Returns null when the edit cannot be expressed as a suggestion; the caller should drop it.
 */
export function suggestSteps(
  doc: PMNode,
  steps: readonly Step[],
  author: SuggestionAuthor,
  options: SuggestOptions = {},
): SuggestResult | null {
  const now = author.now ?? (() => new Date().toISOString());
  const newId = author.newId ?? newUuid;
  const out = new Transform(doc);
  let cursor: number | null = null;

  try {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      // Positions in the step refer to the original document after steps[0..i-1].
      // Take them back to `doc`, then forward through what we have written so far.
      const back = new Mapping(
        steps
          .slice(0, i)
          .map((s) => s.getMap().invert())
          .reverse(),
      );
      const map = (pos: number, assoc: number) => out.mapping.map(back.map(pos, assoc), assoc);

      if (step instanceof ReplaceStep) {
        const r = suggestReplace(out, map(step.from, -1), map(step.to, 1), step, author.authorId, now, newId, options);
        if (r === false) return null;
        cursor = r;
      } else if (
        (step instanceof AddMarkStep || step instanceof RemoveMarkStep) &&
        step.mark.type.name === "comment"
      ) {
        const from = map(step.from, 1);
        const to = map(step.to, -1);
        if (from < to) {
          out.step(step instanceof AddMarkStep ? new AddMarkStep(from, to, step.mark) : new RemoveMarkStep(from, to, step.mark));
        }
      } else {
        return null;
      }
    }
  } catch {
    // A step that no longer fits the rewritten document: refuse the whole edit.
    return null;
  }
  return { transform: out, cursor };
}

function suggestReplace(
  out: Transform,
  from: number,
  to: number,
  step: ReplaceStep,
  authorId: string,
  now: () => string,
  newId: () => string,
  options: SuggestOptions,
): number | false {
  const { slice } = step;
  const crossesBlocks = from < to && !out.doc.resolve(from).sameParent(out.doc.resolve(to));
  // Joining blocks (Backspace at the start of a paragraph) is structural: not tracked.
  if (crossesBlocks && slice.size === 0 && !hasText(out.doc, from, to)) return false;

  let suggestionId: string | undefined;
  let insertAt = to;

  if (from < to) {
    const own: Array<[number, number]> = [];
    const mark: Array<[number, number]> = [];
    out.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isInline) return true;
      const start = Math.max(pos, from);
      const end = Math.min(pos + node.nodeSize, to);
      const ins = findMark(node.marks, "insertion");
      if (ins && ins.attrs.author_id === authorId) own.push([start, end]);
      else if (!findMark(node.marks, "deletion")) mark.push([start, end]);
      return false;
    });

    if (mark.length > 0) {
      const del =
        adjacentSuggestion(out.doc, from, to, "deletion", authorId) ?? suggestionMark(out.doc, "deletion", newId(), authorId, now());
      suggestionId = del.attrs.suggestion_id as string;
      for (const [a, b] of mark) out.addMark(a, b, del);
    }
    // Remove the author's own pending insertions, last first so earlier positions stay valid.
    const before = out.steps.length;
    for (const [a, b] of own.reverse()) out.delete(a, b);
    insertAt = out.mapping.slice(before).map(to, -1);
    from = out.mapping.slice(before).map(from, -1);
  }

  if (slice.size === 0) {
    return options.backward ? from : insertAt;
  }

  const neighbour = adjacentSuggestion(out.doc, insertAt, insertAt, "insertion", authorId);
  const ins =
    neighbour && (!suggestionId || neighbour.attrs.suggestion_id === suggestionId)
      ? neighbour
      : suggestionMark(out.doc, "insertion", suggestionId ?? newId(), authorId, now());
  const before = out.steps.length;
  out.replace(insertAt, insertAt, slice);
  const end = out.mapping.slice(before).map(insertAt, 1);
  // Text pasted from a pending deletion must not arrive already deleted.
  out.removeMark(insertAt, end, out.doc.type.schema.marks.deletion!);
  out.addMark(insertAt, end, ins);
  return end;
}

function hasText(doc: PMNode, from: number, to: number) {
  let found = false;
  doc.nodesBetween(from, to, (node) => {
    if (node.isText) found = true;
    return !found;
  });
  return found;
}

function findMark(marks: readonly Mark[], name: SuggestionKind) {
  return marks.find((m) => m.type.name === name);
}

/**
 * The same author's suggestion mark right next to the range, so typing extends it.
 * Reusing the whole mark (not just its id) keeps one continuous mark instead of one per keystroke.
 */
function adjacentSuggestion(doc: PMNode, from: number, to: number, kind: SuggestionKind, authorId: string): Mark | undefined {
  for (const node of [doc.resolve(from).nodeBefore, doc.resolve(to).nodeAfter]) {
    const mark = node && findMark(node.marks, kind);
    if (mark && mark.attrs.author_id === authorId) return mark;
  }
  return undefined;
}

function suggestionMark(doc: PMNode, kind: SuggestionKind, id: string, authorId: string, createdAt: string): Mark {
  return doc.type.schema.marks[kind]!.create({ suggestion_id: id, author_id: authorId, created_at: createdAt });
}

/** True for the two halves of a suggestion: insertion and deletion marks. */
export function isSuggestionMark(mark: Mark): boolean {
  return mark.type.name === "insertion" || mark.type.name === "deletion";
}

export interface SuggestionRange {
  from: number;
  to: number;
  kind: SuggestionKind;
  mark: Mark;
}

/** Every suggested range in document order; touching text with the same mark is merged. */
export function findSuggestionRanges(doc: PMNode): SuggestionRange[] {
  const ranges: SuggestionRange[] = [];
  doc.descendants((node, pos) => {
    if (!node.isInline) return true;
    for (const mark of node.marks) {
      if (!isSuggestionMark(mark)) continue;
      const last = ranges[ranges.length - 1];
      if (last && last.to === pos && last.mark.eq(mark)) {
        last.to = pos + node.nodeSize;
      } else {
        ranges.push({ from: pos, to: pos + node.nodeSize, kind: mark.type.name as SuggestionKind, mark });
      }
    }
    return false;
  });
  return ranges;
}

export interface Suggestion {
  id: string;
  authorId: string;
  createdAt: string;
  /** Position of the first range, for ordering and scrolling. */
  from: number;
  inserted: string;
  deleted: string;
}

/** Suggestions grouped by id, in document order. */
export function listSuggestions(doc: PMNode): Suggestion[] {
  const byId = new Map<string, Suggestion>();
  for (const r of findSuggestionRanges(doc)) {
    const id = r.mark.attrs.suggestion_id as string;
    let s = byId.get(id);
    if (!s) {
      s = {
        id,
        authorId: r.mark.attrs.author_id as string,
        createdAt: r.mark.attrs.created_at as string,
        from: r.from,
        inserted: "",
        deleted: "",
      };
      byId.set(id, s);
    }
    const text = doc.textBetween(r.from, r.to, "\n", " ");
    if (r.kind === "insertion") s.inserted += text;
    else s.deleted += text;
  }
  return [...byId.values()];
}

/**
 * Accepts or rejects suggestions. `ids` limits it to some suggestions; omit it for all.
 * Returns a transform on `doc` (empty when there was nothing to resolve).
 */
export function resolveSuggestions(
  doc: PMNode,
  action: "accept" | "reject",
  ids?: ReadonlySet<string>,
): Transform {
  const tr = new Transform(doc);
  const ranges = findSuggestionRanges(doc).filter(
    (r) => !ids || ids.has(r.mark.attrs.suggestion_id as string),
  );
  const removeText = ranges.filter((r) => (r.kind === "insertion") === (action === "reject"));
  const keepText = ranges.filter((r) => (r.kind === "insertion") === (action === "accept"));

  for (const r of keepText) tr.removeMark(r.from, r.to, r.mark);
  for (const r of removeText.sort((a, b) => b.from - a.from)) tr.delete(r.from, r.to);
  return tr;
}

/** The title as it reads with pending suggestions rejected: inserted text left out. */
export function documentTitle(doc: PMNode): string {
  let title = "";
  doc.firstChild?.descendants((node) => {
    if (node.isText && !node.marks.some((m) => m.type.name === "insertion")) title += node.text;
  });
  return title;
}
