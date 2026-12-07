import { describe, expect, it } from "vitest";
import { kit, review, toMarkdown } from "./review.ts";

const doc = kit.docFromJSON({
  type: "doc",
  content: [
    { type: "title", content: [{ type: "text", text: "Notes" }] },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "You will recieve " },
        { type: "text", text: "teh update", marks: [{ type: "highlight" }] },
        { type: "text", text: ". It is very very fast." },
      ],
    },
  ],
});

describe("agent review example", () => {
  it("shows the agent's edits as suggestions in Markdown, without changing the text", () => {
    const { suggested } = review(doc, () => true);
    expect(toMarkdown(suggested)).toBe(
      "# Notes\n\nYou will {--recieve--}{++receive++} =={--teh--}{++the++} update==. It is very{-- very--} fast.",
    );
  });

  it("applies only the suggestions the reviewer keeps", () => {
    const { decided } = review(doc, (_deleted, inserted) => inserted !== "");
    expect(toMarkdown(decided)).toBe("# Notes\n\nYou will receive ==the update==. It is very very fast.");
  });
});
