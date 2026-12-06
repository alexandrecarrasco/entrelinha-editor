import type { Mark, Node as PMNode } from "prosemirror-model";
import { AddMarkStep, RemoveMarkStep, ReplaceAroundStep, ReplaceStep, type Step } from "prosemirror-transform";
import { schema } from "./schema.js";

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

/**
 * Decides whether a user with `role` may apply `steps` to `doc`.
 * Returns null when allowed, or the reason for refusing.
 *
 * - viewer: nothing.
 * - commenter: only adding or removing comment marks.
 * - owner, editor: any change, but a suggestion mark they add must carry their own id
 *   as author, unless that exact suggestion is already in the document
 *   (moving or splitting someone else's suggestion is not authoring one).
 */
export function checkStepsAllowed(
  doc: PMNode,
  steps: readonly Step[],
  user: { id: string; role: Role },
): string | null {
  if (user.role === "viewer") return "viewers cannot change documents";

  if (user.role === "commenter") {
    for (const step of steps) {
      const isCommentStep =
        (step instanceof AddMarkStep || step instanceof RemoveMarkStep) &&
        step.mark.type === schema.marks.comment;
      if (!isCommentStep) return "commenters can only add or remove comments";
    }
    return null;
  }

  const existing = suggestionAuthors(doc);
  for (const step of steps) {
    for (const mark of marksAddedBy(step)) {
      if (mark.type !== schema.marks.insertion && mark.type !== schema.marks.deletion) continue;
      const author = mark.attrs.author_id as string;
      if (author === user.id) continue;
      if (existing.get(mark.attrs.suggestion_id as string) === author) continue;
      return "a suggestion must be authored by the user who makes it";
    }
  }
  return null;
}

function suggestionAuthors(doc: PMNode) {
  const authors = new Map<string, string>();
  doc.descendants((node) => {
    for (const mark of node.marks) {
      if (mark.type === schema.marks.insertion || mark.type === schema.marks.deletion) {
        authors.set(mark.attrs.suggestion_id as string, mark.attrs.author_id as string);
      }
    }
    return true;
  });
  return authors;
}

function marksAddedBy(step: Step): Mark[] {
  if (step instanceof AddMarkStep) return [step.mark];
  if (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) {
    const marks: Mark[] = [];
    step.slice.content.descendants((node) => {
      marks.push(...node.marks);
      return true;
    });
    return marks;
  }
  return [];
}
