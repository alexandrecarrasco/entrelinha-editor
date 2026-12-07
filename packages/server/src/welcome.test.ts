import { createKit, listSuggestions, toMarkdown } from "@entrelinha/schema";
import { describe, expect, it } from "vitest";
import { EXTENSIONS } from "./extensions.js";
import { welcomeDocumentJSON } from "./welcome.js";

const ids = { guideId: "g", threadId: "t", suggestionId: "s", createdAt: "2026-12-07T00:00:00.000Z" };

describe("welcome document", () => {
  it("is a valid document with this installation's extensions, with a suggestion and a comment", () => {
    const kit = createKit(EXTENSIONS);
    const doc = kit.docFromJSON(welcomeDocumentJSON(ids, kit.extensions));
    expect(listSuggestions(doc)).toEqual([
      expect.objectContaining({ id: "s", authorId: "g", deleted: "hard", inserted: "easy" }),
    ]);
    expect(toMarkdown(doc)).toContain("| carol@example.com |");
  });

  it("leaves the table out where tables are not installed", () => {
    const kit = createKit();
    const doc = kit.docFromJSON(welcomeDocumentJSON(ids, kit.extensions));
    expect(toMarkdown(doc)).not.toContain("carol@example.com");
  });
});
