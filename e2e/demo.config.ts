import { defineConfig } from "@playwright/test";

/** The recorded demo (scripts/record-demo), not a test: it runs only when asked. */
export default defineConfig({
  testDir: "demo",
  testMatch: /\.demo\.ts$/,
  timeout: 5 * 60_000,
  workers: 1,
  reporter: [["list"]],
  outputDir: "../.cache/demo-output",
  use: {
    baseURL: process.env.E2E_URL ?? "http://localhost:8095",
  },
});
