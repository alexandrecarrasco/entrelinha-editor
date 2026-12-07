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

  it("allows moving someone else's existing suggestion", () => {
    const suggested = suggestSteps(doc, typing, { authorId: "other" })!.transform.doc;
    const from = posOf(suggested, "x");
    const slice = suggested.slice(from, from + 1);
    const copy = new Transform(suggested).replace(suggested.content.size - 1, suggested.content.size - 1, slice).steps;
    expect(checkStepsAllowed(suggested, copy, { id: "u", role: "owner" })).toBeNull();
  });
});
