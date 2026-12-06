import { describe, expect, it } from "vitest";
import { createEmptyDoc, schema } from "./index.js";

describe("schema", () => {
  it("builds a valid empty document", () => {
    const doc = createEmptyDoc();
    expect(() => doc.check()).not.toThrow();
    expect(doc.firstChild?.type.name).toBe("title");
  });

  it("requires the title to come first", () => {
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [{ type: "paragraph" }, { type: "title" }],
    });
    expect(() => doc.check()).toThrow();
  });

  it("round-trips through JSON", () => {
    const doc = createEmptyDoc();
    const copy = schema.nodeFromJSON(doc.toJSON());
    expect(copy.eq(doc)).toBe(true);
  });
});
