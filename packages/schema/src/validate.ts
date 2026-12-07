import type { Node as PMNode } from "prosemirror-model";

/** The core rules a content expression cannot state: no callout anywhere inside a callout. */
export function checkCoreRules(doc: PMNode): void {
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
