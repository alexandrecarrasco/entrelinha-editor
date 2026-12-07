import { describe, expect, it } from "vitest";
import { toMarkdown } from "./index.js";
import { docFromJSON, everyBlockJSON } from "./test-helpers.js";

describe("toMarkdown", () => {
  it("exports every block", () => {
    expect(toMarkdown(docFromJSON(everyBlockJSON()))).toBe(
      [
        "# Every block",
        "",
        "### Section",
        "",
        "**bold** and [link](https://example.org)\\",
        "`code`",
        "",
        "- one",
        "- two",
        "",
        "3. three",
        "",
        "> *quoted*",
        "",
        "```ts",
        "const x = 1;",
        "```",
        "",
        "> [!WARNING]",
        "> careful",
        "",
        '![A cat](/api/assets/abc "The cat")',
        "",
        "---",
        "",
        "end",
      ].join("\n"),
    );
  });

  it("keeps pending suggestions as CriticMarkup", () => {
    const attrs = { suggestion_id: "s", author_id: "a", created_at: "t" };
    const doc = docFromJSON({
      type: "doc",
      content: [
        { type: "title", content: [{ type: "text", text: "T" }] },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "keep " },
            { type: "text", text: "old", marks: [{ type: "deletion", attrs }] },
            { type: "text", text: "new", marks: [{ type: "insertion", attrs }] },
          ],
        },
      ],
    });
    expect(toMarkdown(doc)).toBe("# T\n\nkeep {--old--}{++new++}");
  });
});
