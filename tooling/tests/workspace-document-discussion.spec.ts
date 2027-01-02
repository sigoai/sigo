import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

async function capture(page: Page, state: string) {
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

test("Guests manage anchored discussions on a Document they cannot edit", async ({ browser }) => {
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
    await addWorkspaceMember(d1, workspace.id, guest, { role: "guest", invitedBy: owner });

    const client = createWorkspaceHttpClient({
      serviceOrigin: service.origin.origin,
      workspaceId: workspace.id,
      getToken: () => owner.sessionToken,
    });
    await client.mutate({
      type: "tasks.create",
      mutationId: crypto.randomUUID(),
      payload: { id: "refund", title: "Refund flow" },
    });
    const baseUrl = new URL("/", site.webOrigin);
    baseUrl.searchParams.set("service", service.origin.origin);
    baseUrl.searchParams.set("workspaces", workspace.id);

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
    const guestPage = await openAuthedPage(guest.sessionToken, docUrl);
    const guestBody = guestPage.getByRole("textbox", { name: "Document body" });
    await expect(guestBody).toContainText("Alpha block");
    const panel = guestPage.getByRole("button", { name: "Comments", exact: true });
    await panel.click();
    await expect(guestPage.getByText("Select text or a block to comment.")).toBeVisible();
    await capture(guestPage, "comments-empty");
    await panel.click();
    await guestBody
      .locator("p")
      .first()
      .dblclick({ position: { x: 14, y: 9 } });
    await guestPage.getByRole("button", { name: "Comment", exact: true }).click();
    const guestField = guestPage.getByRole("textbox", { name: "Add a comment" });
    await guestField.click();
    await guestPage.keyboard.insertText("好主意");
    await guestPage.getByRole("button", { name: "Comment", exact: true }).click();

    const rail = guestPage.getByRole("complementary", { name: "Comments" });
    await expect(rail).toContainText("好主意");
    await expect(guestBody.locator('[role="mark"]')).toHaveText("Alpha");
    await expect(guestBody).toHaveAttribute("contenteditable", "false");
    const resolve = rail.getByRole("button", { name: "Resolve thread" });
    await expect(resolve).toBeVisible();
    await capture(guestPage, "comments-guest");
    await resolve.click();
    await expect(guestBody.locator('[role="mark"]')).toHaveCount(0);
    await expect(guestPage.getByRole("button", { name: "Comments", exact: true })).toBeVisible();
    await rail.getByRole("button", { name: "Resolved", exact: true }).click();
    await expect(guestBody.locator('[role="mark"]')).toHaveText("Alpha");
    await rail.getByRole("button", { name: "Reopen thread" }).click();
    await rail.getByRole("button", { name: "Open", exact: true }).click();
    await expect(resolve).toBeVisible();

    const menu = (page: Page, index = 0) =>
      page
        .getByRole("article", { name: "Comment by Guest" })
        .nth(index)
        .getByRole("button", { name: /More actions/ });
    await expect(menu(guestPage)).toBeVisible();
    await menu(guestPage).click();
    await capture(guestPage, "comments-menu");
    await guestPage.getByRole("menuitem", { name: "Edit" }).click();
    const edit = rail.getByRole("textbox", { name: "Edit comment" });
    await expect(edit).toBeFocused();
    await edit.press("End");
    await guestPage.keyboard.insertText(" updated");
    const reply = rail.getByRole("textbox", { name: "Reply" });
    await reply.click();
    await guestPage.keyboard.insertText("Reply here");
    await expect(reply).toHaveText("Reply here");
    const save = rail.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeVisible();
    const button = await save.boundingBox();
    const edge = await rail.boundingBox();
    if (!button || !edge) throw new Error("The comment editor is hidden.");
    expect(button.x + button.width).toBeLessThanOrEqual(edge.x + edge.width);
    await capture(guestPage, "comments-selected");
    await guestPage.reload();
    await expect(edit).toContainText("updated");
    await expect(reply).toHaveText("Reply here");
    await save.click();
    const ownerRail = leenPage.getByRole("complementary", { name: "Comments" });
    await expect(ownerRail).toContainText("好主意 updated");
    await expect(ownerRail).toContainText("Edited");
    await rail.getByRole("button", { name: /React to/ }).click();
    await guestPage.getByRole("menuitemcheckbox", { name: "Thumbs up" }).click();
    await expect(ownerRail.getByRole("button", { name: /^👍 1/ })).toBeVisible();
    await rail.getByRole("button", { name: "Reply", exact: true }).click();
    await menu(guestPage, 1).click();
    await guestPage.getByRole("menuitem", { name: "Resolve with this reply" }).click();
    await rail.getByRole("button", { name: "Resolved", exact: true }).click();
    await expect(rail).toContainText("Conclusion");
    await capture(guestPage, "comments-resolved");
    await reply.pressSequentially("Another");
    await rail.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(ownerRail).toContainText("Another");
    await menu(leenPage).click();
    await expect(leenPage.getByRole("menuitem", { name: "Edit" })).toHaveCount(0);
    await leenPage.getByRole("menuitem", { name: "Delete" }).click();
    await expect(rail).toContainText("Comment deleted");
    await leenPage.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(rail).toContainText("好主意 updated");

    await reply.pressSequentially("@");
    await guestPage.getByRole("option", { name: /Leen/ }).click();
    await guestPage.keyboard.type("see #ref");
    await expect(guestPage.getByRole("option")).toContainText("ENG-1");
    await guestPage.keyboard.press("Enter");
    await guestPage.keyboard.type("and ENG-1");
    await reply.evaluate((target) => {
      const data = new DataTransfer();
      const bytes = Uint8Array.from(
        atob(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        ),
        (c) => c.charCodeAt(0),
      );
      data.items.add(new File([bytes], "ipad.png", { type: "image/png" }));
      target.dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }),
      );
    });
    const attached = rail.getByRole("list", { name: "Attached files" });
    await expect(attached).toHaveText("ipad.png");
    await reply.evaluate((target) => {
      const data = new DataTransfer();
      data.items.add(new File(["Details"], "report.txt", { type: "text/plain" }));
      target.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }),
      );
    });
    await expect(rail.getByRole("list", { name: "Attached files" })).toContainText("report.txt7 B");
    await rail.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(ownerRail).toContainText("@Leen");
    await expect(ownerRail).toContainText("report.txt");
    await expect(ownerRail.getByRole("link", { name: /ENG-1/ })).toHaveCount(2);
    await expect(ownerRail.getByRole("button", { name: "Open ipad.png" })).toBeEnabled();

    await guestPage.locator('[data-slot="document-tree-row"]').first().click({ button: "right" });
    const pin = guestPage.getByRole("menuitemcheckbox", { name: "Available offline" });
    if (!(await pin.isChecked())) await pin.click();
    await expect(pin).toBeChecked();
    await guestPage.keyboard.press("Escape");
    await guestPage.context().setOffline(true);
    await reply.pressSequentially("Offline reply");
    await rail.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(rail.getByText("Sends when you are online")).toBeVisible();
    await guestBody
      .locator("p")
      .last()
      .dblclick({ position: { x: 14, y: 9 } });
    await guestPage.getByRole("button", { name: "Comment", exact: true }).click();
    await guestField.pressSequentially("Offline start");
    await rail.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(rail.getByText("Sends when you are online")).toHaveCount(2);
    await capture(guestPage, "comments-offline");
    await guestPage.context().setOffline(false);
    await expect(ownerRail.getByText("Offline reply", { exact: true })).toHaveCount(1, {
      timeout: 20000,
    });
    await expect(ownerRail.getByText("Offline start", { exact: true })).toHaveCount(1, {
      timeout: 20000,
    });
    await expect(rail.getByText("Sends when you are online")).toHaveCount(0);

    // An edit queued before another person's deletion returns to its field on restore.
    await guestPage.context().setOffline(true);
    await menu(guestPage).click();
    await guestPage.getByRole("menuitem", { name: "Edit" }).click();
    await expect(edit).toBeFocused();
    await guestPage.keyboard.insertText(" from the train");
    await save.click();
    await menu(leenPage).click();
    await leenPage.getByRole("menuitem", { name: "Delete" }).click();
    await expect(ownerRail).toContainText("Comment deleted");
    await guestPage.context().setOffline(false);
    await expect(rail).toContainText("Comment deleted", { timeout: 20000 });
    await leenPage.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(edit).toContainText("from the train");
    await expect(rail.getByRole("alert")).toContainText("The comment was deleted.");
    await guestPage.reload();
    await expect(edit).toContainText("from the train");
  } finally {
    await Promise.allSettled(contexts.map((ctx) => ctx.close()));
    await site.dispose();
  }
});
