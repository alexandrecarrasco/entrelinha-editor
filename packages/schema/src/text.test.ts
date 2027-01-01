import { describe, expect, it } from "vitest";
import { schema } from "./test-helpers.js";
import { documentFileName, hasStorableText, isStorable, storableText } from "./text.js";

const titled = (title: string) => schema.node("doc", null, [schema.node("title", null, title ? [schema.text(title)] : []), schema.node("paragraph")]);

describe("text that can be stored", () => {
  it("is anything but null characters and halves of characters", () => {
    expect(isStorable({ a: ["ação 😀", { b: 1, c: null }] })).toBe(true);
    expect(isStorable({ a: [{ b: "x\0" }] })).toBe(false);
    expect(isStorable(["\ud83d"])).toBe(false);
    expect(storableText("a\0b\ude00 😀")).toBe("ab 😀");
    expect(hasStorableText(titled("😀"))).toBe(true);
    expect(hasStorableText(titled("\ud83d"))).toBe(false);
  });
});

describe("documentFileName", () => {
  it("keeps letters of any script and drops the rest", () => {
    expect(documentFileName(titled('Descrição da ação: "v2" / 日本'))).toBe("Descrição da ação v2  日本");
    expect(documentFileName(titled("?!"))).toBe("document");
    expect(documentFileName(titled(""))).toBe("document");
    expect(documentFileName(titled("é".repeat(100)))).toHaveLength(80);
  });
});
