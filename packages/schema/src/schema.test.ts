import { describe, expect, it } from "vitest";
import { Fragment } from "prosemirror-model";
import { BLOCK_GROUP, checkDocument, createKit, isValidDocument, toMarkdown, type Extension } from "./index.js";
import { createEmptyDoc, docFromJSON, everyBlockJSON, schema } from "./test-helpers.js";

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

describe("createKit", () => {
  const highlight: Extension = {
    name: "highlight",
    marks: { highlight: { parseDOM: [{ tag: "mark" }], toDOM: () => ["mark", 0] } },
    markdown: { marks: { highlight: { open: "==", close: "==" } } },
    validate(doc) {
      doc.descendants((node) => {
        if (node.marks.some((m) => m.type.name === "highlight") && node.text?.includes("secret")) {
          throw new RangeError("secrets cannot be highlighted");
        }
      });
    },
  };

  it("adds an extension's marks, Markdown and rules", () => {
    const kit = createKit([highlight]);
    expect(kit.extensions).toEqual(["highlight"]);
    const doc = kit.docFromJSON({
      type: "doc",
      content: [
        { type: "title", content: [{ type: "text", text: "T" }] },
        { type: "paragraph", content: [{ type: "text", text: "look", marks: [{ type: "highlight" }] }] },
      ],
    });
    expect(toMarkdown(doc)).toBe("# T\n\n==look==");
    const secret = doc.type.schema.text("secret", [doc.type.schema.marks.highlight!.create()]);
    const bad = doc.copy(doc.content.replaceChild(1, doc.child(1).copy(doc.child(1).content.append(Fragment.from(secret)))));
    expect(() => checkDocument(bad)).toThrow("secrets");
  });

  it("refuses clashing names and nodes without a Markdown writer", () => {
    expect(() => createKit([highlight, highlight])).toThrow("given twice");
    expect(() => createKit([{ name: "x", marks: { strong: {} }, markdown: { marks: { strong: { open: "", close: "" } } } }])).toThrow(
      "already exists",
    );
    expect(() => createKit([{ name: "x", nodes: { box: { group: BLOCK_GROUP, content: "text*" } } }])).toThrow("no Markdown writer");
  });

  it("keeps documents of one kit out of another", () => {
    const plain = createKit();
    const withHighlight = createKit([highlight]);
    const json = { type: "doc", content: [{ type: "title" }, { type: "paragraph", content: [{ type: "text", text: "a", marks: [{ type: "highlight" }] }] }] };
    expect(() => plain.docFromJSON(json)).toThrow();
    expect(() => withHighlight.docFromJSON(json)).not.toThrow();
  });
});
