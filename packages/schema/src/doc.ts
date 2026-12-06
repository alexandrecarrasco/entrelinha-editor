import type { Node as PMNode } from "prosemirror-model";
import { schema } from "./schema.js";
import { checkDocument } from "./validate.js";

/** An empty document: a blank title and one blank paragraph. */
export function createEmptyDoc(title = ""): PMNode {
  return schema.node("doc", null, [
    schema.node("title", null, title ? [schema.text(title)] : []),
    schema.node("paragraph"),
  ]);
}

/** Parses stored JSON and refuses anything the schema does not allow. */
export function docFromJSON(json: unknown): PMNode {
  const doc = schema.nodeFromJSON(json);
  checkDocument(doc);
  return doc;
}
