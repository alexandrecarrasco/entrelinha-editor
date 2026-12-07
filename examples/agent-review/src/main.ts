// Run with: pnpm --filter @entrelinha/example-agent-review start
import { kit, review, toMarkdown } from "./review.ts";

const text = (value: string, marks?: object[]) => ({ type: "text", text: value, ...(marks ? { marks } : {}) });
const p = (...content: object[]) => ({ type: "paragraph", content });
const cell = (type: string, value: string) => ({ type, content: [p(text(value))] });

const doc = kit.docFromJSON({
  type: "doc",
  content: [
    { type: "title", content: [text("Release notes")] },
    p(text("You will recieve "), text("teh new version", [{ type: "highlight" }]), text(" on Monday.")),
    p(text("It is very very fast.")),
    {
      type: "table",
      content: [
        { type: "table_row", content: [cell("table_header", "Change"), cell("table_header", "Who")] },
        { type: "table_row", content: [cell("table_cell", "Fix teh export"), cell("table_cell", "Ana")] },
      ],
    },
  ],
});

// Keep replacements (spelling fixes); refuse suggestions that only delete.
const result = review(doc, (_deleted, inserted) => inserted !== "");

console.log("--- Suggested (CriticMarkup) ---\n" + toMarkdown(result.suggested));
console.log("\n--- After review ---\n" + toMarkdown(result.decided));
