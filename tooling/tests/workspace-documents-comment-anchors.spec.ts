import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";

test("Document comments follow edits, moves, deletions and Undo for both members", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const site = await startAccountSite();
  const contexts: BrowserContext[] = [];

  async function openAuthedPage(sessionToken: string, url: string): Promise<Page> {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
    });
    contexts.push(context);
    const page = await context.newPage();
    await signInAs(page, site.service, sessionToken);
    await page.goto(url);
    return page;
  }

  try {
    const { service } = site;
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen" });
    const member = await createTestAccount(d1, { name: "Mei" });

    const createdWs = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Engineering",
        key: "ENG",
        address: "engineering",
        color: "tile-2",
      }),
    });
    expect(createdWs.status).toBe(201);
    const workspace = workspaceSchema.parse(await createdWs.json());
    await addWorkspaceMember(d1, workspace.id, member, { role: "member", invitedBy: owner });

    const baseUrl = new URL("/", site.webOrigin);
    baseUrl.searchParams.set("service", service.origin.origin);
    baseUrl.searchParams.set("workspaces", workspace.id);

    const leenPage = await openAuthedPage(owner.sessionToken, baseUrl.href);
    await leenPage.getByRole("tab", { name: "Documents", exact: true }).click();
    await leenPage.locator('[data-slot="documents-empty-create"]').click();

    const leenTitle = leenPage.getByRole("textbox", { name: "Document title" });
    const leenBody = leenPage.getByRole("textbox", { name: "Document body" });
    await leenTitle.click();
    await leenPage.keyboard.type("Comment Anchors");
    await leenPage.keyboard.press("Enter");
    await expect(leenBody).toBeFocused();

    await leenPage.keyboard.type("Alpha block");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("Beta block");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("Gamma block");

    await expect(leenPage).toHaveURL(/document=comment-anchors-[0-9a-f]{12}/);
    const docUrl = leenPage.url();
    const meiPage = await openAuthedPage(member.sessionToken, docUrl);
    const meiBody = meiPage.getByRole("textbox", { name: "Document body" });
    await expect(meiBody).toContainText("Gamma block", { timeout: 20_000 });

    await leenBody
      .locator("p")
      .first()
      .dblclick({ position: { x: 12, y: 10 } });
    await leenPage.getByRole("button", { name: "Comment", exact: true }).click();
    await leenPage
      .getByRole("textbox", { name: "Add a comment" })
      .pressSequentially("Keep the first word");
    await leenPage.getByRole("button", { name: "Comment", exact: true }).click();
    const mark = leenBody.locator('[role="mark"]');
    const peerMark = meiBody.locator('[role="mark"]');
    await expect(peerMark).toHaveText("Alpha");
    await peerMark.hover();
    const handle = meiPage.getByRole("button", { name: "Drag to reorder or click for block menu" });
    const gamma = meiBody.locator("p", { hasText: "Gamma block" });
    await handle.dragTo(gamma, {
      targetPosition: { x: 40, y: Math.floor((await gamma.boundingBox())!.height * 0.85) },
    });
    await expect(leenBody.locator("p").last().locator('[role="mark"]')).toHaveText("Alpha");
    await expect(meiBody.locator("p").last().locator('[role="mark"]')).toHaveText("Alpha");
    await meiPage.reload();
    await expect(peerMark).toHaveText("Alpha");
    await peerMark.dblclick();
    await meiPage.keyboard.press("Backspace");
    const rail = leenPage.getByRole("complementary", { name: "Comments" });
    const peerRail = meiPage.getByRole("complementary", { name: "Comments" });
    for (const card of [rail, peerRail]) {
      await expect(card).toContainText("These words are gone:");
      await expect(card.locator("s")).toHaveText("Alpha");
      await expect(card).toContainText("Keep the first word");
    }
    await meiPage.keyboard.press(MOD_KEY + "+z");
    await expect(mark).toHaveText("Alpha");
    await peerMark.click();
    await meiPage.keyboard.press("End");
    for (let i = 0; i < 5; i++) await meiPage.keyboard.press("Shift+ArrowLeft");
    await meiPage.getByRole("button", { name: "Comment", exact: true }).click();
    await meiPage
      .getByRole("textbox", { name: "Add a comment" })
      .pressSequentially("Check the second word");
    await meiPage.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(rail).toContainText("Check the second word");
    await meiBody.locator("p").last().hover();
    await handle.click();
    await meiPage.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await expect(leenBody).not.toContainText("Alpha");
    await expect(rail.locator("s")).toHaveText(["Alpha", "block"]);
    const cards = rail.getByRole("region", { name: /Comments, started by/ });
    await cards.last().click();
    await expect
      .poll(async () => {
        const body = (await leenBody.boundingBox())!;
        const first = (await cards.first().boundingBox())!;
        const next = (await cards.last().boundingBox())!;
        return first.y >= body.y + body.height && next.y >= first.y + first.height;
      })
      .toBe(true);
    if (process.env.SIGO_DESIGN_SHOTS) {
      for (const theme of ["light", "dark"] as const) {
        await leenPage.emulateMedia({ colorScheme: theme });
        await expect(leenPage.locator("html")).toHaveClass(
          theme === "dark" ? /(?:^| )dark(?: |$)/ : /^(?!.*\bdark\b)/,
        );
        await recordDesignShot(leenPage, {
          board: "DeskWorkspaceDocuments",
          state: { platform: "web", width: "wide", state: "comments-end" },
          theme,
        });
      }
    }
    await leenPage.setViewportSize({ width: 720, height: 900 });
    const markers = rail.getByRole("button", { name: /Comments, started by/ });
    await expect(markers).toHaveCount(2);
    await expect
      .poll(async () => {
        const body = (await leenBody.boundingBox())!;
        const first = (await markers.first().boundingBox())!;
        const next = (await markers.last().boundingBox())!;
        return first.y >= body.y + body.height && next.y >= first.y + first.height;
      })
      .toBe(true);
    await leenPage.setViewportSize({ width: 1440, height: 900 });
    await expect(cards).toHaveCount(2);
    await cards.first().getByRole("textbox", { name: "Reply" }).pressSequentially("Still relevant");
    await cards.first().getByRole("button", { name: "Reply", exact: true }).click();
    await expect(peerRail).toContainText("Still relevant");
    await meiBody.click();
    await meiPage.keyboard.press(MOD_KEY + "+z");
    await expect(mark).toHaveText(["Alpha", "block"]);
    await expect(peerMark).toHaveText(["Alpha", "block"]);
    await expect(rail.locator("s")).toHaveCount(0);
    await peerMark.first().dblclick();
    await meiPage.keyboard.press("ArrowLeft");
    await meiPage.keyboard.press("ArrowRight");
    await meiPage.keyboard.type("b");
    // A remote collaborator's caret can split a highlight into two spans.
    await expect.poll(async () => (await mark.allTextContents()).join("")).toBe("Ablphablock");
    await checkBlockClipboard(meiPage);
  } finally {
    await Promise.allSettled(contexts.map((ctx) => ctx.close()));
    await site.dispose();
  }
});

// Use Chromium's editor clipboard events without changing the user's clipboard.
async function checkBlockClipboard(page: Page) {
  const body = page.getByRole("textbox", { name: "Document body" });
  const paragraphs = body.locator("p");
  const annotated = paragraphs.filter({ has: page.locator('[role="mark"]') });
  const id = await annotated.getAttribute("data-blockid");
  if (!id) throw new Error("Missing commented block ID");
  await annotated.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("After");
  async function selectBlock() {
    // Include both paragraph breaks so the clipboard contains a whole block.
    await annotated.evaluate((block) => {
      const before = block.previousElementSibling!;
      const after = block.nextElementSibling!;
      window.getSelection()!.setBaseAndExtent(before, before.childNodes.length, after, 0);
    });
    await expect(page.getByRole("button", { name: "Comment", exact: true })).toBeVisible();
  }
  async function transfer(action: "cut" | "copy") {
    await selectBlock();
    const html = await body.evaluate((editor, action) => {
      const clipboardData = new DataTransfer();
      editor.dispatchEvent(
        new ClipboardEvent(action, { clipboardData, bubbles: true, cancelable: true }),
      );
      return clipboardData.getData("text/html");
    }, action);
    expect(html).toContain(id);
    return html;
  }
  async function paste(html: string) {
    await body.evaluate((editor, html) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/html", html);
      editor.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    }, html);
  }
  const cut = await transfer("cut");
  await expect(annotated).toHaveCount(0);
  await paragraphs.first().click();
  await page.keyboard.press("Home");
  await paste(cut);
  await expect(paragraphs.nth(1)).toHaveAttribute("data-blockid", id);
  await expect(annotated).toHaveText("Ablpha block");

  const copy = await transfer("copy");
  await paragraphs.last().click();
  await page.keyboard.press("End");
  await paste(copy);
  const copies = paragraphs.filter({ hasText: "Ablpha block" });
  await expect(copies).toHaveCount(2);
  await expect(annotated).toHaveAttribute("data-blockid", id);
  await expect(copies.last().locator('[role="mark"]')).toHaveCount(0);
  await annotated.hover();
  await page.getByRole("button", { name: "Drag to reorder or click for block menu" }).click();
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
  await expect(copies).toHaveCount(3);
  await expect(annotated).toHaveAttribute("data-blockid", id);
  const ids = await copies.evaluateAll((blocks) =>
    blocks.map((block) => block.getAttribute("data-blockid")),
  );
  expect(new Set(ids).size).toBe(3);

  await page.getByRole("banner").getByRole("button", { name: "New Document" }).click();
  await page.getByRole("textbox", { name: "Document title" }).pressSequentially("Elsewhere");
  await page.keyboard.press("Enter");
  await expect(body).toBeFocused();
  await paste(copy);
  await expect(copies).toHaveAttribute("data-blockid", id);
  await expect(annotated).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Comments", exact: true })).toBeVisible();
}
