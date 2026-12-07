import { expect, test, type Browser, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";

const SHOTS = "screenshots";
mkdirSync(SHOTS, { recursive: true });

async function loginAs(browser: Browser, email: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/");
  await page.getByRole("link", { name: "Log in" }).click();
  await page.locator('input[name="login"]').fill(email);
  await page.locator('input[name="password"]').fill("password");
  await page.locator('button[type="submit"]').click();
  await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();
  return page;
}

async function newDocument(page: Page): Promise<string> {
  await page.getByRole("button", { name: "New document" }).click();
  await expect(page.locator(".editor")).toBeVisible();
  await expect(page.locator(".status")).toHaveText("Saved");
  return page.url().split("/d/")[1]!;
}

/** A 2×2 red PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mP8z8DwnwEJMDGgAQYGBgB9mQH/2kOmGQAAAABJRU5ErkJggg==",
  "base64",
);

test("writes a document with every block, and it comes back the same after reload", async ({ browser }) => {
  const page = await loginAs(browser, "alice@example.com");
  const id = await newDocument(page);
  const editor = page.locator(".editor");

  await page.locator(".doc-title").click();
  await page.keyboard.type("Every block");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Plain text and ");
  await page.keyboard.press("Control+b");
  await page.keyboard.type("bold");
  await page.keyboard.press("Control+b");
  await page.keyboard.type(" and ");
  await page.keyboard.press("Control+e");
  await page.keyboard.type("code");
  await page.keyboard.press("Control+e");
  await page.keyboard.press("Enter");
  await page.keyboard.type("## Section");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- first");
  await page.keyboard.press("Enter");
  await page.keyboard.type("second");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("1. one");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("> quoted");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type(":::warning careful");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("```ts const x = 1;");
  await page.keyboard.press("Control+Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.type("after code");
  await page.keyboard.press("Enter");
  await page.keyboard.type("---");
  await page.keyboard.type("end");
  // A table, from the tables extension's toolbar button. Tab moves between cells.
  await page.getByRole("button", { name: "Insert table" }).click();
  await editor.locator("th p").first().click();
  for (const cell of ["A", "B", "C", "a|b"]) {
    await page.keyboard.type(cell);
    await page.keyboard.press("Tab");
  }
  await expect(page.getByRole("button", { name: "Table options" })).toBeVisible();
  await editor.locator("p", { hasText: /^end$/ }).click();
  await page.keyboard.press("End");
  await expect(page.getByRole("button", { name: "Table options" })).toBeHidden();
  await page.locator('input[type="file"]').setInputFiles({ name: "red.png", mimeType: "image/png", buffer: PNG });

  await expect(editor.locator("h1.doc-title")).toHaveText("Every block");
  await expect(editor.locator("strong")).toHaveText("bold");
  await expect(editor.locator("h2")).toHaveText("Section");
  await expect(editor.locator("ul li")).toHaveCount(2);
  await expect(editor.locator("ol li")).toHaveText(["one"]);
  await expect(editor.locator("blockquote")).toHaveText("quoted");
  await expect(editor.locator(".callout-warning .callout-body")).toHaveText("careful");
  await expect(editor.locator("pre code")).toHaveText("const x = 1;");
  await expect(editor.locator("hr")).toHaveCount(1);
  await expect(editor.locator("figure img")).toBeVisible();
  await expect(editor.locator("th")).toHaveText(["A", "B", "C"]);
  await expect(page.locator(".status")).toHaveText("Saved");
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${SHOTS}/1-every-block.png`, fullPage: true });

  // Inline style="" left behind by layout code is not content.
  const html = async () => (await editor.innerHTML()).replace(/ style=""/g, "");
  const before = await html();
  const markdown = await (await page.request.get(`/api/documents/${id}/export.md`)).text();
  await page.reload();
  await expect(page.locator(".status")).toHaveText("Saved");
  await expect(editor.locator("figure img")).toBeVisible();
  expect(await html()).toBe(before);
  expect(markdown).toContain("# Every block");
  expect(markdown).toContain("**bold**");
  expect(markdown).toContain("> [!WARNING]");
  expect(markdown).toContain("```ts\nconst x = 1;\n```");
  expect(markdown).toContain("| A | B | C |\n| --- | --- | --- |\n| a\\|b |  |  |");
});

test("a new person finds a welcome document with a suggestion and a comment", async ({ browser }) => {
  const page = await loginAs(browser, "carol@example.com");
  await page.getByRole("link", { name: "Welcome to entrelinha" }).first().click();
  const editor = page.locator(".editor");
  await expect(editor.locator("del")).toHaveText("hard");
  await expect(editor.locator("ins")).toHaveText("easy");
  await expect(editor.locator("table")).toContainText("carol@example.com");
  await expect(page.locator(".card.suggestion")).toContainText("entrelinha guide");
  await expect(page.locator(".card.thread")).toContainText("Comments stay attached");
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/5-welcome.png`, fullPage: true });
});

test("two people edit, suggest, comment and see each other", async ({ browser }) => {
  const alice = await loginAs(browser, "alice@example.com");
  const bob = await loginAs(browser, "bob@example.com");
  const id = await newDocument(alice);

  await alice.locator(".doc-title").click();
  await alice.keyboard.type("Shared plan");
  await alice.keyboard.press("Enter");
  await alice.keyboard.type("We ship in March.");

  // Share with Bob through the dialog.
  await alice.getByRole("button", { name: "Share" }).click();
  await alice.getByPlaceholder("Email of someone who has logged in").fill("bob@example.com");
  await alice.getByRole("button", { name: "Add", exact: true }).click();
  await expect(alice.locator(".members li", { hasText: "Bob" })).toBeVisible();
  await alice.getByRole("button", { name: "Close" }).click();

  await bob.goto(`/d/${id}`);
  await expect(bob.locator(".editor p")).toHaveText("We ship in March.");
  await expect(bob.locator(".presence .avatar")).toHaveCount(1);

  // Both type at once, each at the end of the paragraph.
  for (const page of [alice, bob]) {
    await page.locator(".editor p").click();
    await page.keyboard.press("End");
  }
  await Promise.all([alice.keyboard.type(" Alice here."), bob.keyboard.type(" Bob here.")]);
  for (const page of [alice, bob]) {
    await expect(page.locator(".editor p")).toContainText("Alice here.");
    await expect(page.locator(".editor p")).toContainText("Bob here.");
  }
  await expect.poll(async () => (await alice.locator(".editor p").textContent()) === (await bob.locator(".editor p").textContent())).toBe(true);

  // Bob suggests replacing "March" with "April".
  await bob.getByRole("button", { name: "Suggesting" }).click();
  await bob.locator(".editor p").click();
  await bob.keyboard.press("Home");
  for (let i = 0; i < "We ship in ".length; i++) await bob.keyboard.press("ArrowRight");
  for (let i = 0; i < "March".length; i++) await bob.keyboard.press("Shift+ArrowRight");
  await bob.keyboard.type("April");
  await expect(bob.locator(".editor del")).toHaveText("March");
  await expect(bob.locator(".editor ins")).toHaveText("April");
  await expect(alice.locator(".card.suggestion")).toContainText("Bob");
  await alice.screenshot({ path: `${SHOTS}/2-suggestion.png` });

  // Alice comments on "ship".
  await alice.locator(".editor p").click();
  await alice.keyboard.press("Home");
  for (let i = 0; i < 3; i++) await alice.keyboard.press("ArrowRight");
  for (let i = 0; i < 4; i++) await alice.keyboard.press("Shift+ArrowRight");
  await alice.getByRole("button", { name: /Comment/ }).click();
  await alice.getByPlaceholder("Add a comment…").fill("Is the date firm?");
  await alice.locator(".card.new").getByRole("button", { name: "Comment" }).click();
  await expect(bob.locator(".editor .comment")).toHaveText("ship");
  await expect(bob.locator(".card.thread")).toContainText("Is the date firm?");

  // Bob replies; Alice accepts the suggestion.
  await bob.locator(".card.thread").getByPlaceholder("Reply…").fill("Yes, April.");
  await bob.locator(".card.thread").getByRole("button", { name: "Reply" }).click();
  await expect(alice.locator(".card.thread")).toContainText("Yes, April.");
  await alice.waitForTimeout(400);
  await alice.screenshot({ path: `${SHOTS}/3-comment-and-suggestion.png` });
  await alice.locator(".card.suggestion").getByRole("button", { name: "Accept" }).click();
  await expect(bob.locator(".editor p")).toContainText("We ship in April.");
  await expect(bob.locator(".card.suggestion")).toHaveCount(0);

  // Resolve the thread; the highlight goes away for both.
  await alice.locator(".card.thread").getByRole("button", { name: "Resolve" }).click();
  await expect(bob.locator(".editor .comment")).toHaveCount(0);

  // History shows who changed what, and the first version can be compared.
  await alice.getByRole("button", { name: "History" }).click();
  await alice.getByPlaceholder("Name this version").fill("Agreed date");
  await alice.getByRole("button", { name: "Save" }).click();
  await alice.getByRole("button", { name: /Created/ }).click();
  await expect(alice.locator(".legend")).toContainText("Bob");
  await expect(alice.locator(".diff .diff-ins").first()).toBeVisible();
  await alice.screenshot({ path: `${SHOTS}/4-history.png` });
});

test("a viewer cannot type and a commenter can only comment", async ({ browser }) => {
  const alice = await loginAs(browser, "alice@example.com");
  const bob = await loginAs(browser, "bob@example.com");
  const id = await newDocument(alice);
  await alice.locator(".doc-title").click();
  await alice.keyboard.type("Read only");
  await alice.keyboard.press("Enter");
  await alice.keyboard.type("Body text.");
  await alice.request.put(`/api/documents/${id}/members`, { data: { email: "bob@example.com", role: "viewer" } });

  await bob.goto(`/d/${id}`);
  await expect(bob.locator(".badge", { hasText: "View only" })).toBeVisible();
  await expect(bob.locator(".editor")).toHaveAttribute("contenteditable", "false");
  await expect(bob.locator(".toolbar")).toHaveCount(0);

  await alice.request.put(`/api/documents/${id}/members`, { data: { email: "bob@example.com", role: "commenter" } });
  await bob.reload();
  await expect(bob.locator(".badge", { hasText: "Can comment" })).toBeVisible();
  await expect(bob.getByRole("button", { name: /Comment/ })).toBeVisible();
  await expect(bob.getByRole("button", { name: "Bold (Ctrl+B)" })).toHaveCount(0);
});

test("undo works in Suggesting mode, and role changes reach an open document at once", async ({ browser }) => {
  const alice = await loginAs(browser, "alice@example.com");
  const bob = await loginAs(browser, "bob@example.com");
  const id = await newDocument(alice);
  await alice.locator(".doc-title").click();
  await alice.keyboard.type("Live roles");
  await alice.keyboard.press("Enter");
  await alice.keyboard.type("Body text.");
  await alice.request.put(`/api/documents/${id}/members`, { data: { email: "bob@example.com", role: "editor" } });

  await bob.goto(`/d/${id}`);
  await expect(bob.locator(".editor p")).toHaveText("Body text.");
  await bob.getByRole("button", { name: "Suggesting" }).click();
  await bob.locator(".editor p").click();
  await bob.keyboard.press("End");
  await bob.keyboard.type(" Extra.");
  await expect(bob.locator(".editor ins")).toHaveText(" Extra.");
  await bob.keyboard.press("Control+z");
  await expect(bob.locator(".editor ins")).toHaveCount(0);
  await expect(bob.locator(".editor p")).toHaveText("Body text.");
  await expect(alice.locator(".editor p")).toHaveText("Body text.");

  // The owner makes Bob a viewer: his open page turns read-only without a reload.
  await alice.request.put(`/api/documents/${id}/members`, { data: { email: "bob@example.com", role: "viewer" } });
  await expect(bob.locator(".badge", { hasText: "View only" })).toBeVisible();
  await expect(bob.locator(".editor")).toHaveAttribute("contenteditable", "false");

  // Then removes him: the page stops showing the document.
  const info = await (await alice.request.get(`/api/documents/${id}`)).json();
  const bobId = info.members.find((m: { email: string }) => m.email === "bob@example.com").id;
  await alice.request.delete(`/api/documents/${id}/members/${bobId}`);
  await expect(bob.getByText("you no longer have access to this document")).toBeVisible();
});

test("coming back from History keeps the editor, with the cursor in commented text", async ({ browser }) => {
  const page = await loginAs(browser, "alice@example.com");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await newDocument(page);
  await page.locator(".doc-title").click();
  await page.keyboard.type("History and back");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Commented words.");
  await page.locator(".editor p").click();
  await page.keyboard.press("Home");
  for (let i = 0; i < "Commented".length; i++) await page.keyboard.press("Shift+ArrowRight");
  await page.getByRole("button", { name: /Comment/ }).click();
  await page.locator(".card.new textarea").fill("Stay with me");
  await page.locator(".card.new").getByRole("button", { name: "Comment" }).click();
  await expect(page.locator(".card.thread")).toHaveCount(1);

  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.locator(".history-side")).toBeVisible();
  await expect(page.locator(".toolbar")).toHaveCount(0);
  await page.getByRole("button", { name: "History", exact: true }).click();

  await expect(page.locator(".editor p")).toHaveText("Commented words.");
  await expect(page.locator(".card.thread")).toContainText("Stay with me");
  await page.locator(".editor p").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Still typing.");
  await expect(page.locator(".editor p")).toHaveText("Commented words. Still typing.");
  expect(errors).toEqual([]);
});

test("the slash menu, the bar over a selection, in-page confirmations and deleting a document", async ({ browser }) => {
  const page = await loginAs(browser, "alice@example.com");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", () => errors.push("a browser dialog opened"));
  await newDocument(page);
  await page.locator(".doc-title").click();
  await page.keyboard.type("Slash and bubble");
  await page.keyboard.press("Enter");

  // "/" offers blocks; typing narrows the list; Enter inserts.
  await page.keyboard.type("/");
  const menu = page.getByRole("listbox", { name: "Insert a block" });
  await expect(menu.getByRole("option")).toHaveCount(10);
  await page.keyboard.type("head");
  await expect(menu.getByRole("option")).toHaveCount(3);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await page.keyboard.type("A section");
  await expect(page.locator(".editor h2")).toHaveText("A section");

  // Escape keeps the slash as text.
  await page.keyboard.press("Enter");
  await page.keyboard.type("/");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await page.keyboard.type("5 is a fraction");
  await expect(page.locator(".editor > p")).toHaveText("/5 is a fraction");

  // An extension's block is offered too. Near the bottom of the window the menu opens
  // upwards, and stays whole inside the window.
  await page.keyboard.press("Enter");
  for (let i = 0; i < 12; i++) await page.keyboard.press("Enter");
  await page.keyboard.type("/");
  await expect(menu.getByRole("option")).toHaveCount(10);
  const box = (await menu.boundingBox())!;
  expect(box.height).toBeGreaterThan(200);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await page.keyboard.type("table");
  await expect(menu.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.locator(".editor table")).toHaveCount(1);

  // Selected text gets a floating bar.
  const para = page.locator(".editor > p", { hasText: "fraction" });
  await para.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  const bubble = page.getByRole("toolbar", { name: "Selection" });
  await bubble.getByRole("button", { name: "Bold selection" }).click();
  await expect(para.locator("strong")).toHaveText("/5 is a fraction");
  await bubble.getByRole("button", { name: "Add comment" }).click();
  await expect(bubble).toHaveCount(0);
  await page.locator(".card.new textarea").fill("From the bubble");
  await page.locator(".card.new").getByRole("button", { name: "Comment" }).click();
  await expect(page.locator(".card.thread")).toContainText("From the bubble");

  // Reject all asks inside the page; Cancel changes nothing.
  await page.getByRole("button", { name: "Suggesting" }).click();
  await page.locator(".editor h2").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" more");
  await expect(page.locator(".editor ins")).toHaveText(" more");
  await page.getByRole("button", { name: "Reject all" }).click();
  const question = page.getByRole("alertdialog");
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(".editor ins")).toHaveCount(1);
  await page.getByRole("button", { name: "Reject all" }).click();
  await question.getByRole("button", { name: "Reject all" }).click();
  await expect(page.locator(".editor ins")).toHaveCount(0);
  await expect(page.locator(".editor h2")).toHaveText("A section");

  // The owner deletes the document from the list.
  await page.getByRole("link", { name: "Back to documents" }).click();
  const rows = page.locator(".document-list li", { hasText: "Slash and bubble" });
  await expect(rows.first()).toBeVisible();
  // More than one only if an earlier run stopped half way.
  for (let left = await rows.count(); left > 0; left--) {
    await rows.first().hover();
    await rows.first().getByRole("button", { name: "Delete Slash and bubble" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await expect(rows).toHaveCount(left - 1);
  }
  await page.reload();
  await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();
  await expect(rows).toHaveCount(0);
  expect(errors).toEqual([]);
});
