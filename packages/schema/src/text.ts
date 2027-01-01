import type { Node as PMNode } from "prosemirror-model";

/** What PostgreSQL cannot keep: the null character, and half of a two-part character (an emoji cut in two). */
const UNSTORABLE = /[\0\p{Surrogate}]/u;

/** `text` without the characters that cannot be stored. */
export function storableText(text: string): string {
  return text.replace(new RegExp(UNSTORABLE, "gu"), "");
}

/** Whether every string inside a JSON value can be stored. */
export function isStorable(value: unknown): boolean {
  if (typeof value === "string") return !UNSTORABLE.test(value);
  if (typeof value !== "object" || value === null) return true;
  return Object.values(value).every(isStorable);
}

/** Whether the document's text can be stored: an edit can leave half a character without writing any. */
export function hasStorableText(doc: PMNode): boolean {
  let ok = true;
  doc.descendants((node) => {
    if (node.isText && UNSTORABLE.test(node.text!)) ok = false;
    return ok;
  });
  return ok;
}

/** The document's title as a file name, without an extension: letters of any script, digits, "-" and "_". */
export function documentFileName(doc: PMNode): string {
  const name = (doc.firstChild?.textContent ?? "").normalize("NFC").replace(/[^\p{L}\p{M}\p{N}_\- ]+/gu, "");
  return [...name.trim()].slice(0, 80).join("").trim() || "document";
}
