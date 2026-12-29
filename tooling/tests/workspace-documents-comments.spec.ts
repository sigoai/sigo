import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

async function capture(page: Page, state: "comments" | "comments-select" | "comments-new") {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /(?:^| )dark(?: |$)/ : /^(?!.*\bdark\b)/,
    );
    await recordDesignShot(page, {
      board: "DeskWorkspaceDocuments",
      state: { platform: "web", width: "wide", state },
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
      body: JSON.stringify({ name: "Engineering", key: "ENG", color: "tile-2" }),
    });
    expect(createdWs.status).toBe(201);
    const workspace = workspaceSchema.parse(await createdWs.json());
    await addWorkspaceMember(d1, workspace.id, member, { role: "member", invitedBy: owner });
    await addWorkspaceMember(d1, workspace.id, guest, { role: "guest", invitedBy: owner });

    const baseUrl = new URL("/", site.webOrigin);
    baseUrl.searchParams.set("service", service.origin.origin);
    baseUrl.searchParams.set("workspaces", workspace.id);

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

    await expect(leenPage).toHaveURL(/document=block-handle-runbook-[0-9a-f]{12}/);
    const docUrl = leenPage.url();
    const meiPage = await openAuthedPage(member.sessionToken, docUrl);
    const meiBody = meiPage.getByRole("textbox", { name: "Document body" });
    await expect(meiBody).toContainText("Gamma block", { timeout: 20_000 });

    await leenPage.keyboard.press("Shift+ArrowUp");
    const offer = leenPage.getByRole("button", { name: "Comment", exact: true });
    await expect(offer).toBeVisible();
    await capture(leenPage, "comments-select");
    await offer.click();
    const field = leenPage.getByRole("textbox", { name: "Add a comment" });
    await field.pressSequentially("Review this");
    await expect(leenBody.getByRole("mark").first()).toBeVisible();
    await expect(meiPage.getByRole("complementary", { name: "Comments" })).toHaveCount(0);
    await capture(leenPage, "comments-new");
    await leenPage.reload();
    await expect(field).toHaveText("Review this");
    await leenPage.getByRole("button", { name: "Comment", exact: true }).click();
    const thread = meiPage.getByRole("complementary", { name: "Comments" });
    await expect(thread).toContainText("Review this");
    await expect(meiBody.getByRole("mark").first()).toBeVisible();
    await capture(meiPage, "comments");
    const reply = thread.getByRole("textbox", { name: "Reply" });
    await reply.pressSequentially("Agreed");
    await thread.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(leenPage.getByRole("complementary", { name: "Comments" })).toContainText("Agreed");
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
    const guestBody = guestPage.getByRole("textbox", { name: "Document body" });
    await expect(guestBody).toContainText("Alpha block");
    await guestBody
      .locator("p")
      .first()
      .dblclick({ position: { x: 14, y: 9 } });
    await guestPage.getByRole("button", { name: "Comment", exact: true }).click();
    const guestField = guestPage.getByRole("textbox", { name: "Add a comment" });
    await guestField.click();
    await guestPage.keyboard.insertText("好主意");
    await guestPage.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(thread).toContainText("好主意");
  } finally {
    await Promise.allSettled(contexts.map((ctx) => ctx.close()));
    await site.dispose();
  }
});
