import { describe, expect, it } from "vitest";
import { safeReturnTo } from "./auth.js";

describe("safeReturnTo", () => {
  it("keeps paths on this site", () => {
    expect(safeReturnTo("/")).toBe("/");
    expect(safeReturnTo("/d/123?x=1#top")).toBe("/d/123?x=1#top");
  });

  it.each([
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    "evil.example",
    "",
  ])("sends %j home instead", (value) => {
    expect(safeReturnTo(value)).toBe("/");
  });
});
