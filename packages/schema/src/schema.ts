import { Schema, type DOMOutputSpec, type Mark, type Node as PMNode } from "prosemirror-model";

/**
 * Review marks: comments, and the two halves of a suggestion. They may sit on text that
 * also carries formatting, and are the only marks titles and code blocks accept.
 */
const REVIEW_MARKS = "comment insertion deletion";

/** Every block except callout, so a callout can never directly hold another callout. */
const BLOCK = "block callout_content";

export const CALLOUT_KINDS = ["info", "warning", "danger"] as const;
export type CalloutKind = (typeof CALLOUT_KINDS)[number];

export const schema = new Schema({
  nodes: {
    doc: { content: "title block+" },

    title: {
      content: "text*",
      marks: REVIEW_MARKS,
      defining: true,
      parseDOM: [{ tag: "h1.doc-title", priority: 60 }],
      toDOM: () => ["h1", { class: "doc-title" }, 0],
    },

    paragraph: {
      group: BLOCK,
      content: "inline*",
      parseDOM: [{ tag: "p" }],
      toDOM: () => ["p", 0],
    },

    heading: {
      group: BLOCK,
      content: "inline*",
      marks: `em code ${REVIEW_MARKS}`,
      defining: true,
      attrs: { level: { default: 1, validate: (v: unknown) => isLevel(v) } },
      parseDOM: [
        { tag: "h1", attrs: { level: 1 } },
        { tag: "h2", attrs: { level: 2 } },
        { tag: "h3", attrs: { level: 3 } },
        { tag: "h4", attrs: { level: 3 } },
      ],
      toDOM: (node) => [`h${node.attrs.level as number}`, 0],
    },

    bullet_list: {
      group: BLOCK,
      content: "list_item+",
      parseDOM: [{ tag: "ul" }],
      toDOM: () => ["ul", 0],
    },

    ordered_list: {
      group: BLOCK,
      content: "list_item+",
      attrs: { start: { default: 1, validate: "number" } },
      parseDOM: [
        {
          tag: "ol",
          getAttrs: (dom) => ({ start: Number((dom as HTMLElement).getAttribute("start") ?? 1) || 1 }),
        },
      ],
      toDOM: (node) =>
        node.attrs.start === 1 ? ["ol", 0] : ["ol", { start: node.attrs.start as number }, 0],
    },

    list_item: {
      content: "paragraph block*",
      defining: true,
      parseDOM: [{ tag: "li" }],
      toDOM: () => ["li", 0],
    },

    blockquote: {
      group: BLOCK,
      content: "block+",
      defining: true,
      parseDOM: [{ tag: "blockquote" }],
      toDOM: () => ["blockquote", 0],
    },

    code_block: {
      group: BLOCK,
      content: "text*",
      marks: REVIEW_MARKS,
      code: true,
      defining: true,
      attrs: { language: { default: "", validate: "string" } },
      parseDOM: [
        {
          tag: "pre",
          preserveWhitespace: "full",
          getAttrs: (dom) => ({ language: (dom as HTMLElement).dataset.language ?? "" }),
        },
      ],
      toDOM: (node) => [
        "pre",
        node.attrs.language ? { "data-language": node.attrs.language as string } : {},
        ["code", 0],
      ],
    },

    callout: {
      group: "block",
      content: "callout_content+",
      defining: true,
      attrs: { kind: { default: "info", validate: (v: unknown) => require(isCalloutKind(v), "callout kind", v) } },
      parseDOM: [
        {
          tag: "aside.callout",
          getAttrs: (dom) => {
            const kind = (dom as HTMLElement).dataset.kind;
            return { kind: isCalloutKind(kind) ? kind : "info" };
          },
        },
      ],
      toDOM: (node) => [
        "aside",
        { class: "callout", "data-kind": node.attrs.kind as string },
        0,
      ],
    },

    image: {
      group: BLOCK,
      atom: true,
      draggable: true,
      attrs: {
        asset_id: { validate: "string" },
        alt: { default: "", validate: "string" },
        caption: { default: "", validate: "string" },
      },
      parseDOM: [
        {
          tag: "figure[data-asset-id]",
          getAttrs: (dom) => {
            const el = dom as HTMLElement;
            return {
              asset_id: el.dataset.assetId,
              alt: el.querySelector("img")?.getAttribute("alt") ?? "",
              caption: el.querySelector("figcaption")?.textContent ?? "",
            };
          },
        },
      ],
      toDOM: (node): DOMOutputSpec => {
        const { asset_id, alt, caption } = node.attrs as { asset_id: string; alt: string; caption: string };
        const img: DOMOutputSpec = ["img", { src: assetUrl(asset_id), alt }];
        return caption
          ? ["figure", { "data-asset-id": asset_id }, img, ["figcaption", caption]]
          : ["figure", { "data-asset-id": asset_id }, img];
      },
    },

    horizontal_rule: {
      group: BLOCK,
      parseDOM: [{ tag: "hr" }],
      toDOM: () => ["hr"],
    },

    text: { group: "inline" },

    hard_break: {
      group: "inline",
      inline: true,
      selectable: false,
      parseDOM: [{ tag: "br" }],
      toDOM: () => ["br"],
    },
  },

  // A deletion may sit on top of an insertion: one person suggests removing text another
  // suggested adding. Each mark type still excludes itself.
  marks: {
    link: {
      attrs: { href: { validate: (v: unknown) => require(isSafeHref(v), "link href", v) } },
      inclusive: false,
      parseDOM: [
        {
          tag: "a[href]",
          getAttrs: (dom) => {
            const href = (dom as HTMLElement).getAttribute("href");
            return isSafeHref(href) ? { href } : false;
          },
        },
      ],
      toDOM: (mark) => ["a", { href: mark.attrs.href as string, rel: "noopener noreferrer nofollow" }, 0],
    },

    strong: {
      parseDOM: [
        { tag: "strong" },
        { tag: "b", getAttrs: (dom) => (dom as HTMLElement).style.fontWeight !== "normal" && null },
      ],
      toDOM: () => ["strong", 0],
    },

    em: {
      parseDOM: [{ tag: "em" }, { tag: "i" }],
      toDOM: () => ["em", 0],
    },

    code: {
      parseDOM: [{ tag: "code" }],
      toDOM: () => ["code", 0],
    },

    // Overlapping comments are allowed: each thread keeps its own mark.
    comment: {
      attrs: { thread_id: { validate: "string" } },
      excludes: "",
      inclusive: false,
      parseDOM: [
        {
          tag: "span[data-thread-id]",
          getAttrs: (dom) => ({ thread_id: (dom as HTMLElement).dataset.threadId }),
        },
      ],
      toDOM: (mark) => ["span", { class: "comment", "data-thread-id": mark.attrs.thread_id as string }, 0],
    },

    insertion: {
      attrs: SUGGESTION_ATTRS(),
      inclusive: false,
      parseDOM: [{ tag: "ins[data-suggestion-id]", getAttrs: suggestionAttrsFromDOM }],
      toDOM: (mark) => ["ins", suggestionAttrsToDOM(mark), 0],
    },

    deletion: {
      attrs: SUGGESTION_ATTRS(),
      inclusive: false,
      parseDOM: [{ tag: "del[data-suggestion-id]", getAttrs: suggestionAttrsFromDOM }],
      toDOM: (mark) => ["del", suggestionAttrsToDOM(mark), 0],
    },
  },
});

export type EntrelinhaSchema = typeof schema;
export type { PMNode as Node };

function SUGGESTION_ATTRS() {
  return {
    suggestion_id: { validate: "string" },
    author_id: { validate: "string" },
    created_at: { validate: "string" },
  };
}

function suggestionAttrsFromDOM(dom: HTMLElement | string) {
  const el = dom as HTMLElement;
  return {
    suggestion_id: el.dataset.suggestionId,
    author_id: el.dataset.authorId ?? "",
    created_at: el.dataset.createdAt ?? "",
  };
}

function suggestionAttrsToDOM(mark: Mark) {
  return {
    "data-suggestion-id": mark.attrs.suggestion_id as string,
    "data-author-id": mark.attrs.author_id as string,
    "data-created-at": mark.attrs.created_at as string,
  };
}

export function assetUrl(assetId: string) {
  return `/api/assets/${encodeURIComponent(assetId)}`;
}

function isLevel(v: unknown) {
  require(v === 1 || v === 2 || v === 3, "heading level", v);
}

function require(ok: boolean, what: string, value: unknown) {
  if (!ok) throw new RangeError(`invalid ${what}: ${JSON.stringify(value)}`);
}

function isCalloutKind(v: unknown): v is CalloutKind {
  return CALLOUT_KINDS.includes(v as CalloutKind);
}

/** Only web and mail links; never javascript: or data: URLs. */
export function isSafeHref(v: unknown): v is string {
  if (typeof v !== "string") return false;
  return /^(https?:|mailto:|#|\/)/i.test(v.trim());
}
