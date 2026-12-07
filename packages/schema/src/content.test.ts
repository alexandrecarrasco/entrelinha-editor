import { describe, expect, it } from "vitest";
import { suggestContent } from "./content.js";
import { suggestEdits } from "./edits.js";
import { checkDocument, fromMarkdown, toMarkdown } from "./kit.js";
import { listSuggestions, resolveSuggestions } from "./suggestions.js";
import { createEmptyDoc, docOf, schema } from "./test-helpers.js";

const author = { authorId: "agent", newId: () => "s1", now: () => "2026-01-01T00:00:00.000Z" };

const GUIDE = `## Install

Run **one** command, *then* open [the page](https://example.org) and type \`go\`.

1. First
2. Second
   - nested

> A quote.

> [!WARNING]
> Keep the secret safe.

\`\`\`sh
docker compose up -d
\`\`\`

---

### Done`;

describe("Markdown into documents", () => {
  it("reads what the export writes, and writes it back the same", () => {
    const blocks = fromMarkdown(schema, GUIDE);
    expect(blocks.map((b) => b.type.name)).toEqual([
      "heading", "paragraph", "ordered_list", "blockquote", "callout", "code_block", "horizontal_rule", "heading",
    ]);
    expect(blocks[0]!.attrs.level).toBe(1);
    expect(blocks[4]!.attrs.kind).toBe("warning");
    expect(blocks[4]!.textContent).toBe("Keep the secret safe.");
    expect(blocks[5]!.attrs.language).toBe("sh");
    const doc = schema.node("doc", null, [schema.node("title", null, [schema.text("T")]), ...blocks]);
    checkDocument(doc);
    expect(toMarkdown(doc)).toBe(`# T\n\n${GUIDE}`);
  });

  it("drops what the document does not allow, and keeps the words", () => {
    const [heading, paragraph] = fromMarkdown(schema, "## A **bold** [link](https://x.example) title\n\n[bad](javascript:alert(1)) ![a cat](https://elsewhere.example/cat.png)");
    expect(heading!.textContent).toBe("A bold link title");
    expect(heading!.firstChild!.marks).toEqual([]);
    // An unsafe address is never a link: the Markdown reader leaves it as the text it was.
    expect(paragraph!.textContent).toBe("[bad](javascript:alert(1)) a cat");
    paragraph!.forEach((child) => expect(child.marks).toEqual([]));
    const [image] = fromMarkdown(schema, '![A chart](/api/assets/abc-123 "Sales")');
    expect(image!.type.name).toBe("image");
    expect(image!.attrs).toEqual({ asset_id: "abc-123", alt: "A chart", caption: "Sales" });
  });
});

describe("suggesting new content", () => {
  it("writes an empty document as one suggestion, title included", () => {
    const doc = createEmptyDoc();
    const { transform, found } = suggestContent(doc, `# The guide\n\n${GUIDE}`, {}, author);
    expect(found).toBe(true);
    checkDocument(transform.doc);
    expect(transform.doc.firstChild!.textContent).toBe("The guide");
    expect(transform.doc.child(1).type.name).toBe("heading"); // the blank paragraph was written over
    const suggestions = listSuggestions(transform.doc);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({ id: "s1", authorId: "agent", deleted: "" });

    const accepted = resolveSuggestions(transform.doc, "accept").doc;
    expect(toMarkdown(accepted)).toBe(`# The guide\n\n${GUIDE}`);
    const rejected = resolveSuggestions(transform.doc, "reject").doc;
    checkDocument(rejected);
    expect(rejected.textContent).toBe("");
  });

  it("puts content after the block holding some text, or at the end", () => {
    const doc = docOf("T", "First.", "Second.");
    const after = suggestContent(doc, "Between.", { after: "First" }, author).transform.doc;
    expect(after.textBetween(0, after.content.size, "|")).toBe("T|First.|Between.|Second.");
    const end = suggestContent(doc, "## Last\n\nEnd.", {}, author).transform.doc;
    expect(end.textBetween(0, end.content.size, "|")).toBe("T|First.|Second.|Last|End.");
    // A title that is already there stays; "# X" is then an ordinary heading.
    expect(suggestContent(doc, "# X", {}, author).transform.doc.firstChild!.textContent).toBe("T");

    const missing = suggestContent(doc, "x", { after: "not there" }, author);
    expect(missing.found).toBe(false);
    expect(missing.transform.steps).toHaveLength(0);
    expect(() => suggestContent(doc, "  \n", {}, author)).toThrow(RangeError);
  });

  it("formats existing words as a suggestion", () => {
    const doc = docOf("T", "Keep the secret safe.");
    const { transform, notFound } = suggestEdits(doc, [{ find: "the secret", replace: "the **secret** ([why](https://example.org))", formatted: true }], author);
    expect(notFound).toEqual([]);
    checkDocument(transform.doc);
    expect(listSuggestions(transform.doc)).toMatchObject([{ deleted: "the secret", inserted: "the secret (why)" }]);
    expect(toMarkdown(resolveSuggestions(transform.doc, "accept").doc)).toBe("# T\n\nKeep the **secret** ([why](https://example.org)) safe.");
    expect(resolveSuggestions(transform.doc, "reject").doc.eq(doc)).toBe(true);
  });
});
