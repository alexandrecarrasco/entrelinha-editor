import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App } from "./App.js";

describe("App", () => {
  it("renders the shell before the health check answers", () => {
    const html = renderToString(<App />);
    expect(html).toContain("margin");
    expect(html).toContain("checking");
  });
});
