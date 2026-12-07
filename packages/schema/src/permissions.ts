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
 * Decides whether a user with `role` may apply `steps` to `doc`.
 * Returns null when allowed, or the reason for refusing.
 *
 * - viewer: nothing.
 * - commenter: only adding or removing comment marks.
 * - owner, editor: any change, but a suggestion mark they add must carry their own id
 *   as author, unless that exact suggestion is already in the document
 *   (moving or splitting someone else's suggestion is not authoring one), or is in `known`:
 *   suggestions the document had earlier, which undo and restore bring back.
 */
export function checkStepsAllowed(
  doc: PMNode,
  steps: readonly Step[],
  user: { id: string; role: Role },
  known?: ReadonlyMap<string, string>,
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

  const existing = suggestionAuthors(doc);
  for (const [id, author] of known ?? []) if (!existing.has(id)) existing.set(id, author);
  for (const step of steps) {
    const added = marksAddedBy(step);
    if (!added) return "unknown kind of change";
    for (const mark of added) {
      if (!isSuggestionMark(mark)) continue;
      const author = mark.attrs.author_id as string;
      if (author === user.id) continue;
      if (existing.get(mark.attrs.suggestion_id as string) === author) continue;
      return NOT_YOUR_SUGGESTION;
    }
  }
  return null;
}

function suggestionAuthors(doc: PMNode) {
  const authors = new Map<string, string>();
  doc.descendants((node) => {
    for (const mark of node.marks) {
      if (isSuggestionMark(mark)) {
        authors.set(mark.attrs.suggestion_id as string, mark.attrs.author_id as string);
      }
    }
    return true;
  });
  return authors;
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
