import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

async function capture(
  page: Page,
  state: "comments" | "comments-selected" | "comments-select" | "comments-new",
) {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /(?:^| )dark(?: |$)/ : /^(?!.*\bdark\b)/,
    );
    await recordDesignShot(page, {
      board: "DeskWorkspaceDocuments",
      state: {
        platform: "web",
        width: page.viewportSize()?.width === 720 ? "narrow" : "wide",
        state,
      },
      theme,
    });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";

test("Select words or a block, keep drafts local and see a live Document discussion", async ({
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
    const guest = await createTestAccount(d1, { name: "Guest" });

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
    await addWorkspaceMember(d1, workspace.id, guest, { role: "guest", invitedBy: owner });

    const baseUrl = new URL("/", site.webOrigin);
    baseUrl.searchParams.set("service", service.origin.origin);
    baseUrl.pathname = "/engineering/tasks";

    // 1. Leen creates a Document with three paragraphs; Mei and read-only Guest open it.
    const leenPage = await openAuthedPage(owner.sessionToken, baseUrl.href);
    await leenPage.getByRole("tab", { name: "Documents", exact: true }).click();
    await leenPage.locator('[data-slot="documents-empty-create"]').click();

    const leenTitle = leenPage.getByRole("textbox", { name: "Document title" });
    const leenBody = leenPage.getByRole("textbox", { name: "Document body" });
    await leenTitle.click();
    await leenPage.keyboard.type("Block Handle Runbook");
    await leenPage.keyboard.press("Enter");
    await expect(leenBody).toBeFocused();

    await leenPage.keyboard.type("Alpha block");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("Beta block");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("Gamma block");

    await expect(leenPage).toHaveURL(/\/engineering\/documents\/block-handle-runbook-[0-9a-f]{12}/);
    await expect(leenPage).toHaveTitle("Block Handle Runbook - Engineering");
    const docUrl = leenPage.url();
    const oldSlug = docUrl.replace("block-handle-runbook-", "old-name-");
    const meiPage = await openAuthedPage(member.sessionToken, oldSlug);
    await expect(meiPage).toHaveURL(docUrl);
    const meiBody = meiPage.getByRole("textbox", { name: "Document body" });
    await expect(meiBody).toContainText("Gamma block", { timeout: 20_000 });

    await leenPage.keyboard.press("Shift+ArrowUp");
    const offer = leenPage.getByRole("button", { name: "Comment", exact: true });
    await expect(offer).toBeVisible();
    await capture(leenPage, "comments-select");
    await offer.click();
    const field = leenPage.getByRole("textbox", { name: "Add a comment" });
    await field.pressSequentially("Review this");
    await expect(leenBody.locator('[role="mark"]').first()).toBeVisible();
    await expect(meiPage.getByRole("complementary", { name: "Comments" })).toHaveCount(0);
    await capture(leenPage, "comments-new");
    await leenPage.reload();
    await expect(leenPage).toHaveTitle("Block Handle Runbook - Engineering");
    await expect(leenPage).toHaveURL(docUrl);
    await expect(field).toHaveText("Review this");
    await leenPage.getByRole("button", { name: "Comment", exact: true }).click();
    const thread = meiPage.getByRole("complementary", { name: "Comments" });
    await expect(thread).toContainText("Review this");
    await expect(meiBody.locator('[role="mark"]').first()).toBeVisible();
    await capture(meiPage, "comments");
    await meiPage.setViewportSize({ width: 720, height: 900 });
    const marker = thread.getByRole("button", { name: "Comments, started by Leen" });
    await expect(marker).toBeVisible();
    await expect(meiBody).toBeVisible();
    expect(await meiBody.evaluate((el) => el.clientWidth)).toBeGreaterThan(450);
    const controls = meiPage.getByRole("group", { name: "Show threads" });
    const follow = controls.getByRole("button", { name: "Follow", exact: true });
    await follow.click();
    await capture(meiPage, "comments");
    await controls.getByRole("button", { name: "Following", exact: true }).click();
    await expect(follow).toBeVisible();
    await controls.getByRole("button", { name: "Resolved" }).click();
    await expect(marker).toHaveCount(0);
    await controls.getByRole("button", { name: "Open" }).click();
    await marker.press("Enter");
    const popup = thread.getByRole("dialog");
    await expect(popup).toContainText("Review this");
    await capture(meiPage, "comments-selected");
    const reply = thread.getByRole("textbox", { name: "Reply" });
    await reply.pressSequentially("Agreed");
    await meiPage.setViewportSize({ width: 1440, height: 900 });
    await expect(marker).toHaveCount(0);
    await expect(reply).toHaveText("Agreed");
    await meiPage.setViewportSize({ width: 720, height: 900 });
    await expect(popup).toContainText("Agreed");
    await reply.press("Escape");
    await expect(marker).toBeFocused();
    await marker.press("Enter");
    await expect(reply).toHaveText("Agreed");
    await thread.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(leenPage.getByRole("complementary", { name: "Comments" })).toContainText("Agreed");
    await meiPage.setViewportSize({ width: 1440, height: 900 });
    const toggle = meiPage.getByRole("button", { name: "Comments, 1 open" });
    await toggle.click();
    await meiPage.reload();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await meiBody
      .locator("p")
      .first()
      .dblclick({ position: { x: 14, y: 9 } });
    await meiPage.keyboard.press(MOD_KEY + "+Alt+m");
    const draft = meiPage.getByRole("textbox", { name: "Add a comment" });
    await expect(draft).toBeVisible();
    await meiPage.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(draft).toHaveCount(0);
    await meiBody.locator("p").first().hover();
    await meiPage.getByRole("button", { name: "Drag to reorder or click for block menu" }).click();
    await meiPage.getByRole("menuitem", { name: "Comment" }).click();
    await expect(draft).toBeVisible();
    const guestPage = await openAuthedPage(guest.sessionToken, docUrl);
    await guestPage.setViewportSize({ width: 720, height: 900 });
    const guestBody = guestPage.getByRole("textbox", { name: "Document body" });
    await expect(guestBody).toContainText("Alpha block");
    await guestBody
      .locator("p")
      .first()
      .dblclick({ position: { x: 14, y: 9 } });
    await guestPage.getByRole("button", { name: "Comment", exact: true }).click();
    const guestField = guestPage.getByRole("textbox", { name: "Add a comment" });
    await expect(guestField).toBeFocused();
    await guestPage.keyboard.insertText("好主意");
    await capture(guestPage, "comments-new");
    await guestPage.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(thread).toContainText("好主意");
    const guestPopup = guestPage.getByRole("dialog");
    await guestPopup.getByRole("button", { name: /React to/ }).click();
    await guestPage.getByRole("menuitemcheckbox", { name: "Thumbs up" }).click();
    await expect(thread.getByRole("button", { name: /^👍 1/ })).toBeVisible();
    await guestPopup.getByRole("button", { name: /More actions/ }).click();
    await guestPage.getByRole("menuitem", { name: "Edit" }).click();
    const editing = guestPopup.getByRole("textbox", { name: "Edit comment" });
    await editing.press("End");
    await guestPage.keyboard.insertText("。");
    await guestPopup.getByRole("button", { name: "Save", exact: true }).click();
    await expect(thread).toContainText("好主意。");
    await guestPopup.getByRole("button", { name: /More actions/ }).click();
    await guestPage.getByRole("menuitem", { name: "Delete" }).click();
    await expect(thread).not.toContainText("好主意。");

    await leenPage.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            document.documentElement.dataset.copied = text;
          },
        },
      });
    });
    async function menu(text: string) {
      const row = leenPage.getByRole("article", { name: /^Comment by/ }).filter({ hasText: text });
      await row.hover();
      await row.getByRole("button", { name: /More actions/ }).click();
    }
    async function copy(text: string) {
      await menu(text);
      await leenPage.getByRole("menuitem", { name: "Copy link" }).click();
      const href = new URL((await leenPage.locator("html").getAttribute("data-copied")) ?? "");
      expect(href.searchParams.get("service")).toBe(service.origin.origin);
      expect(href.searchParams.get("comment")).toBeTruthy();
      return href.href;
    }
    const rootLink = await copy("Review this");
    const replyLink = await copy("Agreed");
    await guestPage.getByRole("button", { name: "Comments, 1 open" }).click();
    await guestPage.goto(replyLink);
    await expect(guestPage).toHaveURL(/\/engineering\/documents\//);
    const linked = guestPage.getByRole("dialog").getByRole("article").filter({ hasText: "Agreed" });
    await expect(linked).toBeInViewport();
    await expect(linked).toBeFocused();
    await expect(linked).toHaveAttribute("data-lit");
    await expect(linked).not.toHaveAttribute("data-lit");
    await guestPage.getByRole("dialog").getByRole("button", { name: "Resolve thread" }).click();
    await expect(leenPage.getByRole("button", { name: "Comments", exact: true })).toBeVisible();
    await meiPage.goto(rootLink);
    await expect(meiPage.getByRole("button", { name: "Resolved", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(thread).toContainText("Review this");
    await leenPage.getByRole("button", { name: "Resolved", exact: true }).click();
    await menu("Agreed");
    await leenPage.getByRole("menuitem", { name: "Delete" }).click();
    await expect(thread).not.toContainText("Agreed");
    await guestPage.goto(replyLink);
    await expect(guestPage).toHaveURL(/\/engineering\/documents\//);
    await expect(guestPage.getByRole("dialog")).toContainText("Review this");
    await menu("Review this");
    await leenPage.getByRole("menuitem", { name: "Delete" }).click();
    await expect(thread).not.toContainText("Review this");
    await guestPage.goto(rootLink);
    await expect(guestPage.getByText("This comment was deleted")).toBeVisible();
  } finally {
    await Promise.allSettled(contexts.map((ctx) => ctx.close()));
    await site.dispose();
  }
});
