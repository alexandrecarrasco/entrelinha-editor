import MarkdownIt from "markdown-it";
import { Fragment, type Attrs, type Mark, type NodeType, type Node as PMNode, type Schema } from "prosemirror-model";
import { CALLOUT_KINDS, isSafeHref } from "./schema.js";

/*
 * Markdown to document nodes: the way in for text written outside the editor (by an AI
 * agent). It reads what the export writes: headings, lists, quotes, callouts
 * ("> [!WARNING]"), code, rules, images of uploaded files, bold, italic, code and links.
 * Extensions add their own blocks (tables) with token rules.
 */

type Token = ReturnType<InstanceType<typeof MarkdownIt>["parse"]>[number];

/** What to make of a markdown-it block token pair (`<name>_open` … `<name>_close`). */
export type MarkdownTokenRule =
  /** The pair itself makes nothing; what is inside goes to the block around it. */
  | { skip: true }
  | {
      /** The node to make. */
      node: string;
      attrs?: (token: Token) => Attrs | null;
      /** For blocks whose text markdown-it gives bare (table cells): the node to wrap it in. */
      wrapInline?: string;
    };

export interface MarkdownReading {
  /** Token rules by name, without `_open`. */
  tokens: Record<string, MarkdownTokenRule>;
  /** markdown-it rules to turn on beyond CommonMark, such as "table". */
  enable?: string[];
}

export const coreMarkdownReading: MarkdownReading = {
  tokens: {
    paragraph: { node: "paragraph" },
    // The title is the document's only level-1 heading in Markdown: "##" is the editor's first level.
    heading: { node: "heading", attrs: (token) => ({ level: Math.min(3, Math.max(1, Number(token.tag.slice(1)) - 1)) }) },
    blockquote: { node: "blockquote" },
    bullet_list: { node: "bullet_list" },
    ordered_list: { node: "ordered_list", attrs: (token) => ({ start: Number(token.attrGet("start") ?? 1) || 1 }) },
    list_item: { node: "list_item" },
  },
};

interface Frame {
  type: NodeType | null; // null: the top level
  attrs: Attrs | null;
  content: PMNode[];
  wrapInline: NodeType | null;
  /** Set when a paragraph holds nothing but an image: the image stands in its place. */
  image?: PMNode;
}

const ASSET = /^(?:https?:\/\/[^/]+)?\/api\/assets\/([^/?#]+)$/;
const CALLOUT = /^\[!([A-Za-z]+)\]\s*/;

export interface MarkdownReader {
  /** Whole blocks. Throws a RangeError when the Markdown asks for something the document cannot hold. */
  blocks(schema: Schema, markdown: string): PMNode[];
  /** Text with its formatting, for inside a block of type `parent`. Line breaks become spaces. */
  inline(schema: Schema, markdown: string, parent: NodeType): PMNode[];
}

export function createMarkdownReader(readings: readonly MarkdownReading[]): MarkdownReader {
  const rules: Record<string, MarkdownTokenRule> = {};
  const md = new MarkdownIt("commonmark", { html: false });
  for (const reading of readings) {
    Object.assign(rules, reading.tokens);
    if (reading.enable?.length) md.enable(reading.enable);
  }

  function make(type: NodeType, attrs: Attrs | null, content: PMNode[]): PMNode {
    let node = type.createAndFill(attrs, content);
    if (!node) {
      // A list item that starts with a list, say: put what is required in front.
      const fragment = Fragment.fromArray(content);
      const before = type.contentMatch.fillBefore(fragment);
      if (before) node = type.createAndFill(attrs, before.append(fragment));
    }
    if (!node) throw new RangeError(`this Markdown cannot be written in the document: a ${type.name.replace(/_/g, " ")} cannot hold that`);
    return node;
  }

  function readInline(schema: Schema, children: readonly Token[], parent: NodeType): { nodes: PMNode[]; image: PMNode | null } {
    const nodes: PMNode[] = [];
    let marks: readonly Mark[] = [];
    const { em, strong, code, link } = schema.marks;
    const breakType = schema.nodes.hard_break;
    const text = (value: string, extra?: Mark) => {
      if (!value) return;
      const all = extra ? extra.addToSet(marks) : marks;
      nodes.push(schema.text(value, all.filter((m) => parent.allowsMarkType(m.type))));
    };
    const lineBreak = () => {
      if (breakType && parent.contentMatch.matchType(breakType)) nodes.push(breakType.create());
      else text(" ");
    };
    let image: PMNode | null = null;

    for (const token of children) {
      switch (token.type) {
        case "text":
          // The export writes a line break inside a table cell as <br>.
          token.content.split(/<br\s*\/?>/i).forEach((part, i) => {
            if (i > 0) lineBreak();
            text(part);
          });
          break;
        case "softbreak":
          text(" ");
          break;
        case "hardbreak":
          lineBreak();
          break;
        case "code_inline":
          text(token.content, code?.create());
          break;
        case "em_open":
          if (em) marks = em.create().addToSet(marks);
          break;
        case "em_close":
          if (em) marks = em.removeFromSet(marks);
          break;
        case "strong_open":
          if (strong) marks = strong.create().addToSet(marks);
          break;
        case "strong_close":
          if (strong) marks = strong.removeFromSet(marks);
          break;
        case "link_open": {
          const href = token.attrGet("href");
          if (link && isSafeHref(href)) marks = link.create({ href }).addToSet(marks);
          break;
        }
        case "link_close":
          if (link) marks = link.removeFromSet(marks);
          break;
        case "image": {
          const asset = ASSET.exec(String(token.attrGet("src") ?? ""));
          const type = schema.nodes.image;
          if (asset && type && children.length === 1) {
            image = type.create({ asset_id: decodeURIComponent(asset[1]!), alt: token.content, caption: token.attrGet("title") ?? "" });
          } else {
            text(token.content); // an image from elsewhere: its description stays
          }
          break;
        }
        default:
          if (!token.type.endsWith("_open") && !token.type.endsWith("_close")) text(token.content);
      }
    }
    return { nodes, image };
  }

  /** A quote that starts with "[!KIND]" is a callout of that kind. */
  function calloutFrom(schema: Schema, content: PMNode[]): PMNode | null {
    const type = schema.nodes.callout;
    const first = content[0];
    const lead = first?.type.name === "paragraph" && first.firstChild?.isText ? CALLOUT.exec(first.firstChild.text!) : null;
    const kind = lead?.[1]!.toLowerCase();
    if (!type || !first || !lead || !(CALLOUT_KINDS as readonly string[]).includes(kind!)) return null;
    const rest = first.cut(lead[0].length);
    const body = rest.content.size > 0 || content.length === 1 ? [rest, ...content.slice(1)] : content.slice(1);
    return type.createAndFill({ kind }, body);
  }

  function blocks(schema: Schema, markdown: string): PMNode[] {
    const need = (name: string) => {
      const type = schema.nodes[name];
      if (!type) throw new RangeError(`this document has no ${name.replace(/_/g, " ")}`);
      return type;
    };
    const stack: Frame[] = [{ type: null, attrs: null, content: [], wrapInline: null }];
    const top = () => stack[stack.length - 1]!;

    for (const token of md.parse(markdown, {})) {
      if (token.type === "inline") {
        const frame = top();
        const parent = frame.wrapInline ?? (frame.type?.isTextblock ? frame.type : need("paragraph"));
        const { nodes, image } = readInline(schema, token.children ?? [], parent);
        if (image && frame.type?.name === "paragraph") frame.image = image;
        else if (frame.type?.isTextblock) frame.content.push(...nodes);
        else frame.content.push(make(parent, null, nodes));
      } else if (token.type === "fence" || token.type === "code_block") {
        const text = token.content.replace(/\n$/, "");
        const language = token.type === "fence" ? (token.info.trim().split(/\s+/)[0] ?? "") : "";
        top().content.push(need("code_block").create({ language }, text ? schema.text(text) : null));
      } else if (token.type === "hr") {
        top().content.push(need("horizontal_rule").create());
      } else if (token.type.endsWith("_open")) {
        const rule = rules[token.type.slice(0, -5)];
        if (!rule || "skip" in rule) continue;
        stack.push({
          type: need(rule.node),
          attrs: rule.attrs?.(token) ?? null,
          content: [],
          wrapInline: rule.wrapInline ? need(rule.wrapInline) : null,
        });
      } else if (token.type.endsWith("_close")) {
        const rule = rules[token.type.slice(0, -6)];
        if (!rule || "skip" in rule) continue;
        const frame = stack.pop()!;
        const node =
          frame.image ??
          (frame.type!.name === "blockquote" ? calloutFrom(schema, frame.content) : null) ??
          make(frame.type!, frame.attrs, frame.content);
        top().content.push(node);
      } else if (token.content.trim()) {
        // Something this reader does not know: keep its words.
        top().content.push(make(need("paragraph"), null, [schema.text(token.content.trim())]));
      }
    }
    return stack[0]!.content;
  }

  return {
    blocks,
    inline: (schema, markdown, parent) => readInline(schema, md.parseInline(markdown, {})[0]?.children ?? [], parent).nodes,
  };
}
