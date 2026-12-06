import { describe, expect, it } from "vitest";
import { commonEnds } from "./routes.js";

const narrowed = (a: string, b: string) => {
  const { prefix, suffix } = commonEnds(a, b);
  return [a.slice(prefix, a.length - suffix), b.slice(prefix, b.length - suffix)];
};

describe("commonEnds", () => {
  it("narrows a replacement to the words that change", () => {
    expect(narrowed("words here", "phrases here")).toEqual(["words", "phrases"]);
    expect(narrowed("the cat sat", "the dog sat")).toEqual(["cat", "dog"]);
    expect(narrowed("teh end", "the end")).toEqual(["teh", "the"]);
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
