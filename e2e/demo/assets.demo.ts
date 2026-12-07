import { readFileSync } from "node:fs";
import { test } from "@playwright/test";

/*
 * Renders the project page's images from docs/assets/banner.svg: PNG previews in light and
 * dark, and the 1280×640 social preview GitHub shows when the repository is shared.
 * Needs no running server.
 */

const ASSETS = "/work/docs/assets";

test("banner and social preview", async ({ browser }) => {
  for (const colorScheme of ["light", "dark"] as const) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 360 }, colorScheme });
    await page.goto(`file://${ASSETS}/banner.svg`);
    await page.screenshot({ path: `${ASSETS}/banner-${colorScheme}.png`, omitBackground: true });
    await page.close();
  }

  const page = await browser.newPage({ viewport: { width: 1280, height: 640 }, colorScheme: "light" });
  const banner = `data:image/svg+xml;base64,${readFileSync(`${ASSETS}/banner.svg`).toString("base64")}`;
  await page.setContent(`
    <body style="margin:0;width:1280px;height:640px;display:flex;flex-direction:column;align-items:center;justify-content:center;
                 gap:34px;background:linear-gradient(135deg,#f8fafc,#e0e7ff);font-family:system-ui,sans-serif">
      <img src="${banner}" width="1120" style="border-radius:24px;box-shadow:0 20px 60px rgba(15,23,42,.18)">
      <div style="font-size:30px;color:#334155">Collaborative documents with review at the centre</div>
    </body>`);
  await page.waitForLoadState("load");
  await page.screenshot({ path: `${ASSETS}/social-preview.png` });
});
