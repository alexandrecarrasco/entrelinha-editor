import { Fragment, type Mark, type Node as PMNode } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import { findText } from "./edits.js";
import { fromMarkdown } from "./kit.js";
import type { SuggestionAuthor } from "./suggestions.js";
import { newUuid } from "./uuid.js";

export interface ContentResult {
  /** The steps, against the document given; empty when `after` was not found. */
  transform: Transform;
  suggestionId: string;
  /** False when the text to insert after is not in the document. */
  found: boolean;
}

const TITLE_LINE = /^\s*#[ \t]+(.+?)[ \t]*#*[ \t]*(?:\n|$)/;

/**
 * Adds new content, written as Markdown, as one suggestion signed by `author`: every word
 * of it carries the insertion mark, so accepting keeps it and rejecting removes the words.
 * The blocks themselves (paragraphs, list items, table cells) go in directly, as they do when
 * a person presses Enter in suggestion mode: rejecting leaves them empty.
 *
 * It goes after the top-level block containing `after`, or at the end. A first line "# Title"
 * becomes the document's title when it has none.
 */
export function suggestContent(doc: PMNode, markdown: string, where: { after?: string | undefined }, author: SuggestionAuthor): ContentResult {
  const schema = doc.type.schema;
  const suggestionId = (author.newId ?? newUuid)();
  const mark = schema.marks.insertion!.create({
    suggestion_id: suggestionId,
    author_id: author.authorId,
    created_at: (author.now ?? (() => new Date().toISOString()))(),
  });
  const tr = new Transform(doc);

  let at: number | null = null;
  if (where.after !== undefined) {
    const range = findText(doc, where.after);
    if (!range) return { transform: tr, suggestionId, found: false };
    at = doc.resolve(range.from).after(1);
  }

  const title = doc.firstChild!;
  const titleLine = title.content.size === 0 ? TITLE_LINE.exec(markdown) : null;
  if (titleLine) markdown = markdown.slice(titleLine[0].length);
  const blocks = fromMarkdown(schema, markdown).map((block) => inserted(block, mark));
  if (blocks.length === 0 && !titleLine) throw new RangeError("there is nothing to add: the Markdown is empty");

  // Later positions first, so the earlier one stays where it is.
  if (blocks.length > 0) {
    const last = doc.lastChild!;
    const blank = at === null && doc.childCount > 1 && last.type.name === "paragraph" && last.content.size === 0;
    // A blank last paragraph is where a person would start writing: write there.
    if (blank) tr.replaceWith(doc.content.size - last.nodeSize, doc.content.size, blocks);
    else tr.insert(at ?? doc.content.size, blocks);
  }
  if (titleLine) tr.insert(1, schema.text(titleLine[1]!, [mark]));
  tr.doc.check();
  return { transform: tr, suggestionId, found: true };
}

/** `node` with the insertion mark on all its text. */
function inserted(node: PMNode, mark: Mark): PMNode {
  if (node.isText) return node.mark(mark.addToSet(node.marks));
  if (node.isLeaf) return node;
  const marksText = node.type.allowsMarkType(mark.type);
  const children: PMNode[] = [];
  node.forEach((child) => children.push(child.isText && !marksText ? child : inserted(child, mark)));
  return node.copy(Fragment.fromArray(children));
}
