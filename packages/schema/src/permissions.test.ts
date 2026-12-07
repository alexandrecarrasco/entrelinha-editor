import { AddNodeMarkStep, Step, Transform } from "prosemirror-transform";
import { describe, expect, it } from "vitest";
import { checkStepsAllowed, suggestSteps } from "./index.js";
import { docOf, insertText, posOf, schema } from "./test-helpers.js";

const doc = docOf("T", "hello");
const at = posOf(doc, "hello");
const typing = insertText(new Transform(doc), "x", at).steps;
const commenting = new Transform(doc).addMark(at, at + 5, schema.marks.comment!.create({ thread_id: "t" })).steps;

describe("checkStepsAllowed", () => {
  it("refuses every change from a viewer", () => {
    expect(checkStepsAllowed(doc, commenting, { id: "u", role: "viewer" })).toMatch(/viewer/);
  });

  it("lets a commenter comment but not edit", () => {
    expect(checkStepsAllowed(doc, commenting, { id: "u", role: "commenter" })).toBeNull();
    expect(checkStepsAllowed(doc, typing, { id: "u", role: "commenter" })).toMatch(/commenter/);
  });

  it("lets an editor edit", () => {
    expect(checkStepsAllowed(doc, typing, { id: "u", role: "editor" })).toBeNull();
  });

  it("refuses a suggestion signed with someone else's name", () => {
    const forged = suggestSteps(doc, typing, { authorId: "someone-else" })!.transform.steps;
    expect(checkStepsAllowed(doc, forged, { id: "u", role: "editor" })).toMatch(/authored/);
    const own = suggestSteps(doc, typing, { authorId: "u" })!.transform.steps;
    expect(checkStepsAllowed(doc, own, { id: "u", role: "editor" })).toBeNull();
  });

  it("refuses a forged suggestion on an inline node", () => {
    const withBreak = new Transform(doc).insert(at, schema.nodes.hard_break!.create()).doc;
    const forged = new AddNodeMarkStep(
      at,
      schema.marks.insertion!.create({ suggestion_id: "s", author_id: "victim", created_at: "2026-01-01T00:00:00Z" }),
    );
    expect(checkStepsAllowed(withBreak, [forged], { id: "u", role: "editor" })).toMatch(/authored/);
  });

  it("refuses kinds of change it does not know", () => {
    class Unknown extends Step {
      apply = () => {
        throw new Error("not used");
      };
      getMap = () => {
        throw new Error("not used");
      };
      invert = () => this;
      map = () => this;
      toJSON = () => ({ stepType: "unknown" });
    }
    expect(checkStepsAllowed(doc, [new Unknown()], { id: "u", role: "editor" })).toMatch(/unknown/);
  });

  it("refuses new words under someone else's existing suggestion", () => {
    const suggested = suggestSteps(doc, typing, { authorId: "other" })!.transform.doc;
    const from = posOf(suggested, "x");
    const theirs = suggested.nodeAt(from)!.marks;
    // Typed next to it, and typed far from it: both would read as the other person's words.
    for (const pos of [from + 1, suggested.content.size - 1]) {
      const forged = new Transform(suggested).insert(pos, schema.text("y", theirs)).steps;
      expect(checkStepsAllowed(suggested, forged, { id: "u", role: "owner" })).toMatch(/authored/);
    }
    // Marking text that is already there as their suggestion is refused too.
    const marked = new Transform(suggested).addMark(posOf(suggested, "ello"), posOf(suggested, "ello") + 4, theirs[0]!).steps;
    expect(checkStepsAllowed(suggested, marked, { id: "u", role: "owner" })).toMatch(/authored/);
  });

  it("lets a suggestion that was accepted come back as it read before", () => {
    const suggested = suggestSteps(doc, typing, { authorId: "other" })!.transform.doc;
    const from = posOf(suggested, "x");
    const mark = suggested.nodeAt(from)!.marks[0]!;
    const accepted = new Transform(suggested).removeMark(from, from + 1, mark).doc;
    const undo = new Transform(accepted).addMark(from, from + 1, mark).steps;
    const user = { id: "u", role: "owner" as const };
    expect(checkStepsAllowed(accepted, undo, user)).toMatch(/authored/);
    const key = JSON.stringify(["insertion", mark.attrs.suggestion_id, "other"]);
    expect(checkStepsAllowed(accepted, undo, user, new Map([[key, new Set(["x"])]]))).toBeNull();
    // More than it ever said is still refused.
    const more = new Transform(accepted).addMark(from, from + 3, mark).steps;
    expect(checkStepsAllowed(accepted, more, user, new Map([[key, new Set(["x"])]]))).toMatch(/authored/);
  });

  it("allows moving someone else's existing suggestion", () => {
    const suggested = suggestSteps(doc, typing, { authorId: "other" })!.transform.doc;
    const from = posOf(suggested, "x");
    const moved = new Transform(suggested);
    moved.replace(suggested.content.size - 1, suggested.content.size - 1, suggested.slice(from, from + 1)).delete(from, from + 1);
    expect(checkStepsAllowed(suggested, moved.steps, { id: "u", role: "owner" })).toBeNull();
  });

  it("allows copying someone else's existing suggestion", () => {
    const suggested = suggestSteps(doc, typing, { authorId: "other" })!.transform.doc;
    const from = posOf(suggested, "x");
    const slice = suggested.slice(from, from + 1);
    const copy = new Transform(suggested).replace(suggested.content.size - 1, suggested.content.size - 1, slice).steps;
    expect(checkStepsAllowed(suggested, copy, { id: "u", role: "owner" })).toBeNull();
  });
});
