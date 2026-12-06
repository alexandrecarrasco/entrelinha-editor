import type { Node as PMNode } from "prosemirror-model";

/**
 * Checks a document against the schema and the rules a content expression cannot state.
 * Throws a RangeError naming the first problem found.
 */
export function checkDocument(doc: PMNode): void {
  doc.check();
  doc.descendants((node, pos) => {
    if (node.type.name === "callout") {
      node.descendants((inner) => {
        if (inner.type.name === "callout") {
          throw new RangeError(`callout at ${pos} contains another callout`);
        }
        return true;
      });
      return false;
    }
    return true;
  });
}

export function isValidDocument(doc: PMNode): boolean {
  try {
    checkDocument(doc);
    return true;
  } catch {
    return false;
  }
}
