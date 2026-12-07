import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

/*
 * A newsroom on deadline, recorded for the project page. Two screens side by side:
 * Alice, the reporter, on the left; Bob, the editor, on the right. Carol (copy desk) and an
 * AI fact-checking agent join from off screen. Everything is fictional.
 */

const SIZE = { width: 1060, height: 720 };
const VIDEOS = "../.cache/demo";

const STORY = {
  headline: "Council approves £12m flood barrier for Riverside",
  standfirst:
    "The city council voted 31 to 9 on Tuesday night to build a flood barrier along the Riverside embankment, two winters after the river flooded 400 homes.",
  next: "Construction is due to start in March and will take two years.",
  quote: "“We cannot ask people to live with this risk for another decade,” said councillor Maria Okafor.",
  embargo: "Embargoed until 18:00. Do not publish before the council confirms the vote.",
};

async function login(browser: Browser, email: string) {
  const context = await browser.newContext({ viewport: SIZE });
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("link", { name: "Log in" }).click();
  await page.locator('input[name="login"]').fill(email);
  await page.locator('input[name="password"]').fill("password");
  await page.locator('button[type="submit"]').click();
  await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();
  return context;
}

/** Logs everyone in off camera, then opens their windows together so the recordings line up. */
async function recordedWindows(browser: Browser, emails: string[]): Promise<Array<{ context: BrowserContext; page: Page }>> {
  const states = [];
  for (const email of emails) {
    const loggedIn = await login(browser, email);
    states.push(await loggedIn.storageState());
    await loggedIn.close();
  }
  return Promise.all(
    states.map(async (storageState) => {
      const context = await browser.newContext({ viewport: SIZE, storageState, recordVideo: { dir: VIDEOS, size: SIZE } });
      const page = await context.newPage();
      page.on("dialog", (d) => void d.accept());
      return { context, page };
    }),
  );
}

/** A screenshot for the README, without the caption bar. */
async function still(page: Page, name: string) {
  await page.evaluate(() => document.getElementById("demo-caption")?.style.setProperty("visibility", "hidden"));
  await page.screenshot({ path: `${VIDEOS}/${name}.png` });
  await page.evaluate(() => document.getElementById("demo-caption")?.style.removeProperty("visibility"));
}

/** The caption bar along the bottom of a window: who this is, and what is happening. */
async function caption(page: Page, who: string, text: string) {
  await page.evaluate(
    ([who, text]) => {
      let bar = document.getElementById("demo-caption");
      if (!bar) {
        bar = document.createElement("div");
        bar.id = "demo-caption";
        bar.style.cssText =
          "position:fixed;left:0;right:0;bottom:0;z-index:99999;pointer-events:none;" +
          "background:rgba(17,24,39,.94);color:#fff;font:500 21px/1.35 system-ui,sans-serif;" +
          "padding:14px 26px 16px;box-shadow:0 -2px 12px rgba(0,0,0,.25)";
        document.body.appendChild(bar);
      }
      bar.innerHTML = "";
      const label = document.createElement("div");
      label.textContent = who;
      label.style.cssText = "font:700 13px/1.4 system-ui,sans-serif;letter-spacing:.08em;color:#93c5fd;margin-bottom:3px";
      const line = document.createElement("div");
      line.textContent = text;
      bar.append(label, line);
    },
    [who, text],
  );
}

const pause = (page: Page, ms: number) => page.waitForTimeout(ms);

/** Selects the first occurrence of `text` in the document. */
async function select(page: Page, text: string) {
  await page.evaluate((needle) => {
    const root = document.querySelector(".editor")!;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const i = node.textContent!.indexOf(needle);
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + needle.length);
      (root as HTMLElement).focus();
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    throw new Error(`"${needle}" not found`);
  }, text);
  await pause(page, 150);
}

/** Puts the cursor right after `text`. */
async function cursorAfter(page: Page, text: string) {
  await select(page, text);
  await page.keyboard.press("ArrowRight");
}

test("newsroom", async ({ browser }) => {
  const ALICE = "ALICE · REPORTER";
  const BOB = "BOB · EDITOR";

  const carol = await login(browser, "carol@example.com"); // copy desk, off screen
  const [alice, bob] = (await recordedWindows(browser, ["alice@example.com", "bob@example.com"])) as [
    { context: BrowserContext; page: Page },
    { context: BrowserContext; page: Page },
  ];
  const a = alice.page;
  const b = bob.page;

  await Promise.all([a.goto("/"), b.goto("/")]);
  await caption(a, ALICE, "Alice is back from the council meeting and starts the story.");
  await caption(b, BOB, "Bob runs tonight's front page. He is waiting for Alice's copy.");
  await pause(a, 4000);

  // --- The reporter files the story -------------------------------------------------------
  await a.getByRole("button", { name: "New document" }).click();
  await expect(a.locator(".status")).toHaveText("Saved");
  await caption(a, ALICE, "A structured document: headline, standfirst, sections, quote, notes.");
  await a.locator(".doc-title").click();
  await a.keyboard.type(STORY.headline, { delay: 50 });
  await a.keyboard.press("Enter");
  await a.keyboard.type(STORY.standfirst, { delay: 14 });
  await a.keyboard.press("Enter");
  await a.keyboard.type("## What happens next", { delay: 25 });
  await a.keyboard.press("Enter");
  await a.keyboard.type(STORY.next, { delay: 8 });
  await a.keyboard.press("Enter");
  await a.keyboard.type("> ", { delay: 25 });
  await a.keyboard.type(STORY.quote, { delay: 8 });
  await a.keyboard.press("Enter");
  await a.keyboard.press("Enter");
  await a.keyboard.type(":::warning ", { delay: 25 });
  await a.keyboard.type(STORY.embargo, { delay: 8 });
  await a.keyboard.press("Enter");
  await a.keyboard.press("Enter");
  await caption(a, ALICE, "The costs go in a table: tables are an extension, added without touching the core.");
  await a.getByRole("button", { name: "Insert table" }).click();
  await a.locator(".editor th p").first().click();
  for (const cell of ["Item", "Cost", "", "Barrier", "£9.5m", "", "Pumping stations", "£2.9m"]) {
    if (cell) await a.keyboard.type(cell, { delay: 20 });
    await a.keyboard.press("Tab");
  }
  // The cursor is in the third column, which she does not need.
  await a.getByRole("button", { name: "Table options" }).click();
  await pause(a, 900);
  await a.getByRole("menuitem", { name: "Delete column" }).click();
  await pause(a, 2500);

  // --- Sharing -------------------------------------------------------------------------------
  await caption(a, ALICE, "She shares it: Bob can edit, Carol on the copy desk can comment.");
  await a.getByRole("button", { name: "Share" }).click();
  const email = a.getByPlaceholder("Email of someone who has logged in");
  await email.fill("bob@example.com");
  await a.getByLabel("Role", { exact: true }).selectOption("editor");
  await a.getByRole("button", { name: "Add", exact: true }).click();
  await expect(a.locator(".members li", { hasText: "Bob" })).toBeVisible();
  await email.fill("carol@example.com");
  await a.getByLabel("Role", { exact: true }).selectOption("commenter");
  await a.getByRole("button", { name: "Add", exact: true }).click();
  await expect(a.locator(".members li", { hasText: "Carol" })).toBeVisible();
  await pause(a, 2500);
  await caption(a, ALICE, "And she adds the fact-checking agent. Agents get their own identity and token.");
  await a.getByPlaceholder("New agent name").fill("Fact-check desk");
  await a.getByRole("button", { name: "Create agent" }).click();
  const token = (await a.locator(".token code").textContent())!.trim();
  await still(a, "still-share");
  await pause(a, 4000);
  await a.getByRole("button", { name: "Close" }).click();
  const documentId = a.url().split("/d/")[1]!;

  // --- Live editing and suggestions ----------------------------------------------------------
  await b.goto(`/d/${documentId}`);
  await caption(b, BOB, "Bob opens the story. Each sees the other's cursor, live.");
  await caption(a, ALICE, "Bob has joined: his avatar and cursor appear.");
  await expect(b.locator(".editor .doc-title")).toHaveText(STORY.headline);
  await pause(b, 3500);

  await caption(b, BOB, "In Suggesting mode, his edits are proposals: nothing is overwritten.");
  await b.getByRole("button", { name: "Suggesting" }).click();
  await caption(a, ALICE, "Alice keeps writing at the same time. Nobody waits for anybody.");
  await cursorAfter(a, "two years.");
  await Promise.all([
    a.keyboard.type(" Residents will see the designs in January.", { delay: 45 }),
    (async () => {
      await select(b, "Tuesday night");
      await b.keyboard.type("Tuesday", { delay: 60 });
      await pause(b, 400);
      await select(b, "400 homes");
      await b.keyboard.type("more than 400 homes", { delay: 60 });
    })(),
  ]);
  await expect(a.locator(".card.suggestion", { hasText: "Bob" }).first()).toBeVisible();
  await caption(a, ALICE, "Bob's suggestions appear for Alice at once, signed with his name.");
  await pause(a, 4000);

  // --- The AI agent fact-checks ----------------------------------------------------------------
  await caption(a, ALICE, "The fact-check agent reads the story through the API and sends corrections.");
  await caption(b, BOB, "An agent can only suggest. The server refuses anything else.");
  const response = await a.request.post(`/api/documents/${documentId}/suggestions`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      edits: [
        { find: "£12m flood barrier", replace: "£12.4m flood barrier" },
        { find: "voted 31 to 9", replace: "voted 31 to 8" },
      ],
    },
  });
  expect(response.status()).toBe(201);
  await expect(b.locator(".card.suggestion", { hasText: "Fact-check desk" })).toHaveCount(2);
  await pause(b, 600);
  await still(b, "still-suggestions");
  await pause(b, 4000);

  // --- The copy desk comments --------------------------------------------------------------------
  const c = await carol.newPage();
  await c.goto(`/d/${documentId}`);
  await expect(c.locator(".editor .doc-title")).toBeVisible();
  await select(c, "said councillor Maria Okafor");
  await c.getByRole("button", { name: /Comment/ }).click();
  await c.getByPlaceholder("Add a comment…").fill("Is this quote on the record? Do we have the audio?");
  await c.locator(".card.new").getByRole("button", { name: "Comment" }).click();
  await expect(a.locator(".card.thread", { hasText: "on the record" })).toBeVisible();
  await c.close(); // Carol leaves; her cursor goes with her
  await caption(a, ALICE, "Carol on the copy desk questions the quote. Alice answers in the thread.");
  await caption(b, BOB, "Comments stay attached to their words, even while the text changes.");
  await pause(a, 3500);
  const thread = a.locator(".card.thread", { hasText: "on the record" });
  await thread.getByPlaceholder("Reply…").click();
  await a.keyboard.type("Yes, on the record. Audio is in the shared folder, 21:40.", { delay: 30 });
  await thread.getByRole("button", { name: "Reply" }).click();
  await expect(b.locator(".card.thread", { hasText: "21:40" })).toBeVisible();
  await pause(a, 600);
  await still(a, "still-comments");
  await pause(a, 2500);

  // --- Decisions -----------------------------------------------------------------------------------
  await caption(a, ALICE, "Alice accepts Bob's edits.");
  await caption(b, BOB, "Bob checks the agent's figures against the table and accepts them.");
  const accept = async (page: Page, author: string) => {
    const card = page.locator(".card.suggestion", { hasText: author }).first();
    await card.getByRole("button", { name: "Accept" }).click();
    await pause(page, 1600);
  };
  await accept(a, "Bob");
  await accept(b, "Fact-check desk");
  await accept(a, "Bob");
  await accept(b, "Fact-check desk");
  await expect(b.locator(".card.suggestion")).toHaveCount(0);
  await expect(a.locator(".editor .doc-title")).toHaveText("Council approves £12.4m flood barrier for Riverside");
  await caption(b, BOB, "The quote is confirmed, so he resolves the thread.");
  await pause(b, 2000);
  await b.locator(".card.thread", { hasText: "21:40" }).getByRole("button", { name: "Resolve" }).click();
  await pause(b, 2500);

  // --- History ---------------------------------------------------------------------------------------
  await caption(b, BOB, "Before publishing, he names this version. Every change is kept, with its author.");
  await caption(a, ALICE, "Nothing was lost on the way: history is never cut, even by a restore.");
  await b.getByRole("button", { name: "History" }).click();
  await b.getByPlaceholder("Name this version").fill("Ready for web, 17:52");
  await pause(b, 600);
  await b.getByRole("button", { name: "Save" }).click();
  await b.getByRole("button", { name: /Created/ }).click();
  await expect(b.locator(".legend")).toContainText("Fact-check desk");
  await pause(b, 600);
  await still(b, "still-history");
  await pause(b, 5000);

  await caption(a, ALICE, "entrelinha: real-time editing, suggestions, comments and AI agents that can only suggest.");
  await caption(b, BOB, "Open source, self-hosted. Try it: docker compose up");
  await pause(a, 6000);

  await carol.close();
  await alice.context.close();
  await bob.context.close();
  await a.video()!.saveAs(`${VIDEOS}/alice.webm`);
  // Off camera: the welcome document every new person gets.
  const welcome = await (await login(browser, "alice@example.com")).newPage();
  await welcome.setViewportSize(SIZE);
  await welcome.goto("/");
  await welcome.getByRole("link", { name: "Welcome to entrelinha" }).click();
  await welcome.locator(".card.suggestion").waitFor();
  await welcome.waitForTimeout(500);
  await welcome.screenshot({ path: `${VIDEOS}/still-welcome.png` });
  await b.video()!.saveAs(`${VIDEOS}/bob.webm`);
});
