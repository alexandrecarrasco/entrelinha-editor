import { describe, expect, it } from "vitest";
import { checkDocument, createEmptyDoc, docFromJSON, isValidDocument, schema } from "./index.js";
import { everyBlockJSON } from "./test-helpers.js";

describe("schema", () => {
  it("has the thirteen nodes and seven marks of the plan", () => {
    const nodes = Object.keys(schema.nodes).filter((n) => n !== "text");
    expect(nodes).toHaveLength(13);
    expect(Object.keys(schema.marks).sort()).toEqual(
      ["code", "comment", "deletion", "em", "insertion", "link", "strong"],
    );
  });

  it("builds a valid empty document with the title first", () => {
    const doc = createEmptyDoc("Hello");
    expect(isValidDocument(doc)).toBe(true);
    expect(doc.firstChild?.type.name).toBe("title");
    expect(doc.firstChild?.textContent).toBe("Hello");
  });

  it("refuses a document without a title first", () => {
    expect(() => docFromJSON({ type: "doc", content: [{ type: "paragraph" }, { type: "title" }] })).toThrow();
  });

  it("refuses a second title", () => {
    expect(() =>
      docFromJSON({ type: "doc", content: [{ type: "title" }, { type: "title" }] }),
    ).toThrow();
  });

  it("refuses images inside headings", () => {
    expect(() =>
      docFromJSON({
        type: "doc",
        content: [
          { type: "title" },
          { type: "heading", attrs: { level: 1 }, content: [{ type: "image", attrs: { asset_id: "a" } }] },
        ],
      }),
    ).toThrow();
  });

  it("refuses formatting in code blocks but accepts review marks", () => {
    const withBold = {
      type: "doc",
      content: [
        { type: "title" },
        { type: "code_block", content: [{ type: "text", text: "x", marks: [{ type: "strong" }] }] },
      ],
    };
    expect(() => docFromJSON(withBold)).toThrow();
    const withComment = structuredClone(withBold);
    withComment.content[1]!.content![0]!.marks = [{ type: "comment", attrs: { thread_id: "t" } } as never];
    expect(() => docFromJSON(withComment)).not.toThrow();
  });

  it("refuses a callout directly inside another", () => {
    const inner = { type: "callout", content: [{ type: "paragraph" }] };
    expect(() =>
      docFromJSON({ type: "doc", content: [{ type: "title" }, { type: "callout", content: [inner] }] }),
    ).toThrow();
  });

  it("refuses a callout nested deeper inside another", () => {
    const inner = { type: "callout", content: [{ type: "paragraph" }] };
    const json = {
      type: "doc",
      content: [
        { type: "title" },
        {
          type: "callout",
          content: [{ type: "blockquote", content: [inner] }],
        },
      ],
    };
    const doc = schema.nodeFromJSON(json);
    expect(() => checkDocument(doc)).toThrow(/callout/);
  });

  it("refuses invalid attributes", () => {
    const heading = (level: number) => ({
      type: "doc",
      content: [{ type: "title" }, { type: "heading", attrs: { level } }],
    });
    expect(() => docFromJSON(heading(2))).not.toThrow();
    expect(() => docFromJSON(heading(4))).toThrow();
    expect(() =>
      docFromJSON({ type: "doc", content: [{ type: "title" }, { type: "callout", attrs: { kind: "x" }, content: [{ type: "paragraph" }] }] }),
    ).toThrow();
  });

  it("refuses javascript: links", () => {
    const link = (href: string) => ({
      type: "doc",
      content: [
        { type: "title" },
        { type: "paragraph", content: [{ type: "text", text: "x", marks: [{ type: "link", attrs: { href } }] }] },
      ],
    });
    expect(() => docFromJSON(link("https://example.org"))).not.toThrow();
    expect(() => docFromJSON(link("javascript:alert(1)"))).toThrow();
  });

  it("round-trips a document with every block through JSON", () => {
    const json = everyBlockJSON();
    const doc = docFromJSON(json);
    const again = docFromJSON(JSON.parse(JSON.stringify(doc.toJSON())));
    expect(again.eq(doc)).toBe(true);
    const types = new Set<string>();
    doc.descendants((n) => {
      types.add(n.type.name);
      return true;
    });
    for (const name of Object.keys(schema.nodes)) {
      if (name !== "doc") expect(types).toContain(name);
    }
  });
});
