import type { Mark, Node as PMNode } from "prosemirror-model";
import { isSuggestionMark } from "./suggestions.js";
import {
  AddMarkStep,
  AddNodeMarkStep,
  AttrStep,
  DocAttrStep,
  RemoveMarkStep,
  RemoveNodeMarkStep,
  ReplaceAroundStep,
  ReplaceStep,
  type Step,
} from "prosemirror-transform";

export const ROLES = ["owner", "editor", "commenter", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export function isRole(v: unknown): v is Role {
  return ROLES.includes(v as Role);
}

export function canEdit(role: Role) {
  return role === "owner" || role === "editor";
}

export function canComment(role: Role) {
  return role !== "viewer";
}

export const NOT_YOUR_SUGGESTION = "a suggestion must be authored by the user who makes it";

/**
 * The text each suggestion has carried at earlier versions of a document, by `suggestionKey`.
 * The server builds it from the document's history when a change brings a suggestion back.
 */
export type PastSuggestions = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * Decides whether a user with `role` may apply `steps` to `doc`.
 * Returns null when allowed, or the reason for refusing.
 *
 * - viewer: nothing.
 * - commenter: only adding or removing comment marks.
 * - owner, editor: any change, but a suggestion mark they add must carry their own id as
 *   author. Someone else's suggestion may only be put back as it was: after the steps, each
 *   stretch of text under that suggestion that the steps added to must read as (part of)
 *   what the suggestion says in `doc`, or said at an earlier version (`known`). That covers
 *   moving a suggestion, undoing an accept or a reject, and undoing a deletion inside one,
 *   and refuses new words signed with another person's name.
 *
 * What this cannot stop: an editor may still delete part of a pending suggestion directly,
 * which changes how the rest reads. The step history records who did it.
 */
export function checkStepsAllowed(
  doc: PMNode,
  steps: readonly Step[],
  user: { id: string; role: Role },
  known?: PastSuggestions,
): string | null {
  if (user.role === "viewer") return "viewers cannot change documents";

  if (user.role === "commenter") {
    for (const step of steps) {
      const isCommentStep =
        (step instanceof AddMarkStep || step instanceof RemoveMarkStep) &&
        step.mark.type.name === "comment";
      if (!isCommentStep) return "commenters can only add or remove comments";
    }
    return null;
  }

  const added = steps.map(marksAddedBy);
  if (added.includes(null)) return "unknown kind of change";
  const isForeign = (mark: Mark) => isSuggestionMark(mark) && mark.attrs.author_id !== user.id;
  if (!added.some((marks) => marks!.some(isForeign))) return null;

  // Where the steps add someone else's suggestion marks, in the coordinates of the document
  // after all the steps.
  let touched: Array<{ from: number; to: number }> = [];
  let after = doc;
  for (const [i, step] of steps.entries()) {
    const result = step.apply(after);
    // A step that does not apply is refused by the caller, with a better message.
    if (result.failed || !result.doc) return null;
    const map = step.getMap();
    touched = touched.map((r) => ({ from: map.map(r.from, -1), to: map.map(r.to, 1) }));
    if (added[i]!.some(isForeign)) touched.push(rangeWrittenBy(step, result.doc));
    after = result.doc;
  }
  if (touched.length === 0) return null;

  const before = suggestionRuns(doc);
  for (const [key, runs] of suggestionRuns(after)) {
    if (suggestionKeyAuthor(key) === user.id) continue;
    for (const run of runs) {
      if (!touched.some((r) => r.from < run.to && run.from < r.to)) continue;
      const now = before.get(key)?.some((b) => b.text.includes(run.text));
      if (now) continue;
      let earlier = false;
      for (const text of known?.get(key) ?? []) if (text.includes(run.text)) earlier = true;
      if (!earlier) return NOT_YOUR_SUGGESTION;
    }
  }
  return null;
}

/** The ids of the suggestions by other people that `steps` add marks for. */
export function foreignSuggestionIds(steps: readonly Step[], userId: string): string[] {
  const ids = new Set<string>();
  for (const step of steps) {
    for (const mark of marksAddedBy(step) ?? []) {
      if (isSuggestionMark(mark) && mark.attrs.author_id !== userId) ids.add(mark.attrs.suggestion_id as string);
    }
  }
  return [...ids];
}

/** Names one half of a suggestion: its kind, id and author. */
export function suggestionKey(mark: Mark): string {
  return JSON.stringify([mark.type.name, mark.attrs.suggestion_id, mark.attrs.author_id]);
}

function suggestionKeyAuthor(key: string): string {
  return (JSON.parse(key) as [string, string, string])[2];
}

export interface SuggestionRun {
  from: number;
  to: number;
  text: string;
}

/**
 * Every unbroken stretch of content under each suggestion mark, by `suggestionKey`.
 * Inline nodes that are not text (a line break) count as one placeholder character.
 */
export function suggestionRuns(doc: PMNode): Map<string, SuggestionRun[]> {
  const runs = new Map<string, SuggestionRun[]>();
  doc.descendants((node, pos) => {
    if (!node.isInline) return true;
    for (const mark of node.marks) {
      if (!isSuggestionMark(mark)) continue;
      const key = suggestionKey(mark);
      const text = node.isText ? node.text! : "\ufffc";
      let list = runs.get(key);
      if (!list) runs.set(key, (list = []));
      const last = list[list.length - 1];
      if (last && last.to === pos) {
        last.to = pos + node.nodeSize;
        last.text += text;
      } else {
        list.push({ from: pos, to: pos + node.nodeSize, text });
      }
    }
    return false;
  });
  return runs;
}

/** The range a step wrote to, in the document after it. */
function rangeWrittenBy(step: Step, after: PMNode): { from: number; to: number } {
  if (step instanceof AddMarkStep) return { from: step.from, to: step.to };
  if (step instanceof AddNodeMarkStep) return { from: step.pos, to: step.pos + (after.nodeAt(step.pos)?.nodeSize ?? 1) };
  const { from, to } = step as ReplaceStep | ReplaceAroundStep;
  return { from, to: step.getMap().map(to, 1) };
}

/** The marks a step can add, or null for a kind of step this check does not know. */
function marksAddedBy(step: Step): Mark[] | null {
  if (step instanceof AddMarkStep || step instanceof AddNodeMarkStep) return [step.mark];
  if (step instanceof RemoveMarkStep || step instanceof RemoveNodeMarkStep) return [];
  if (step instanceof AttrStep || step instanceof DocAttrStep) return [];
  if (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) {
    const marks: Mark[] = [];
    step.slice.content.descendants((node) => {
      marks.push(...node.marks);
      return true;
    });
    return marks;
  }
  return null;
}
