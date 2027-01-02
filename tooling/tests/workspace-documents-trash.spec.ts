import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  createDocumentId,
  documentShortIdFromId,
} from "../../contexts/documents/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

// End-to-end acceptance tests for Document soft delete, live read-only + seamless Undo,
// Trash list & permissions, former-parent top-level restore notice, and `trash` design screenshots (SIGO-794).

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
});

async function captureTrashDesign(page: Page) {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /(?:^| )dark(?: |$)/ : /^(?!.*\bdark\b)/,
    );
    await recordDesignShot(page, {
      board: "DeskWorkspaceDocuments",
      state: { platform: "web", state: "trash" },
      theme,
    });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("Document soft delete, live read-only and seamless Undo, Trash permissions, former-parent fallback, and trash design shots", async ({
  browser,
}) => {
  test.setTimeout(120_000);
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
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    expect(createdWs.status).toBe(201);
    const workspace = workspaceSchema.parse(await createdWs.json());
    await addWorkspaceMember(d1, workspace.id, member, { role: "member", invitedBy: owner });
    await addWorkspaceMember(d1, workspace.id, guest, { role: "guest", invitedBy: owner });

    const ownerClient = createWorkspaceHttpClient({
      serviceOrigin: service.origin.origin,
      workspaceId: workspace.id,
      getToken: () => owner.sessionToken,
    });
    const memberClient = createWorkspaceHttpClient({
      serviceOrigin: service.origin.origin,
      workspaceId: workspace.id,
      getToken: () => member.sessionToken,
    });

    const createDoc = async (
      client: typeof ownerClient,
      title: string,
      parentId?: string,
    ): Promise<string> => {
      const id = createDocumentId();
      await client.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_DOCUMENT_MUTATION,
        payload: { id, title, ...(parentId ? { parentId } : {}) },
      });
      return id;
    };

    // Seed Document tree matching DeskWorkspaceDocuments:
    await createDoc(ownerClient, "Getting started");
    const paymentsId = await createDoc(ownerClient, "Payments");
    const runbookId = await createDoc(ownerClient, "Checkout runbook", paymentsId);
    const drillId = await createDoc(ownerClient, "Safari drill notes", runbookId);
    await createDoc(ownerClient, "Refund policy", paymentsId);

    const q4LaunchId = await createDoc(ownerClient, "Q4 launch");
    const releaseChecklistId = await createDoc(memberClient, "Release checklist", q4LaunchId);
    await createDoc(ownerClient, "Launch timeline", q4LaunchId);
    await createDoc(ownerClient, "Launch metrics", q4LaunchId);
    await createDoc(ownerClient, "Launch staffing", q4LaunchId);

    const vendorContactsId = await createDoc(ownerClient, "Vendor contacts");
    const oldRefundFlowId = await createDoc(memberClient, "Old refund flow");
    await createDoc(memberClient, "Legacy chargeback notes", oldRefundFlowId);

    const runbookUrl = new URL("/", site.webOrigin);
    runbookUrl.searchParams.set("service", service.origin.origin);
    runbookUrl.searchParams.set("workspaces", workspace.id);
    runbookUrl.searchParams.set("document", `checkout-runbook-${documentShortIdFromId(runbookId)}`);

    const drillUrl = new URL("/", site.webOrigin);
    drillUrl.searchParams.set("service", service.origin.origin);
    drillUrl.searchParams.set("workspaces", workspace.id);
    drillUrl.searchParams.set("document", `safari-drill-notes-${documentShortIdFromId(drillId)}`);

    // 1. Open "Checkout runbook" as Leen (Owner) and its child "Safari drill notes" as Mei (Member).
    const leenPage = await openAuthedPage(owner.sessionToken, runbookUrl.href);
    const meiPage = await openAuthedPage(member.sessionToken, drillUrl.href);

    await expect(leenPage.getByRole("textbox", { name: "Document title" })).toHaveText(
      "Checkout runbook",
    );
    await expect(meiPage.getByRole("textbox", { name: "Document title" })).toHaveText(
      "Safari drill notes",
    );

    const meiBody = meiPage.getByRole("textbox", { name: "Document body" });
    await meiBody.click();
    await meiPage.keyboard.type("Initial drill note.");
    await expect(meiBody).toContainText("Initial drill note.");

    await meiBody
      .locator("p")
      .first()
      .dblclick({ position: { x: 14, y: 9 } });
    const comment = meiPage.getByRole("button", { name: "Comment", exact: true });
    await comment.click();
    await meiPage
      .getByRole("textbox", { name: "Add a comment" })
      .pressSequentially("Confirm drill date");
    await comment.click();
    const rail = meiPage.getByRole("complementary", { name: "Comments" });
    await expect(rail).toContainText("Confirm drill date");

    // 2. Leen deletes "Checkout runbook" (with 1 nested child) via DocumentRowMenu -> NO confirm dialog, Undo toast appears!
    const runbookRow = leenPage.locator(
      `[data-slot="document-tree-row"][data-document-id="${runbookId}"]`,
    );
    await runbookRow.click({ button: "right" });
    const rowMenu = leenPage.locator('[data-slot="document-row-menu"]');
    await expect(rowMenu).toBeVisible();
    await rowMenu.getByRole("menuitem", { name: "Delete" }).click();

    await expect(leenPage.getByRole("dialog")).toHaveCount(0);
    const undoToast = leenPage.locator('[data-slot="task-toast"]');
    await expect(undoToast).toBeVisible();
    await expect(undoToast).toContainText('Deleted "Checkout runbook" (and 1 nested Document)');

    // 3. BOTH Leen (on deleted root) and Mei (on deleted child) immediately switch to read-only with clear banner!
    await expect(leenPage.locator('[data-slot="document-deleted-banner"]')).toBeVisible();
    await expect(leenPage.getByRole("textbox", { name: "Document body" })).toHaveAttribute(
      "contenteditable",
      "false",
    );

    await expect(meiPage.locator('[data-slot="document-deleted-banner"]')).toBeVisible();
    await expect(meiPage.locator('[data-slot="document-deleted-banner"]')).toContainText(
      "Checkout runbook",
    );
    await expect(meiPage.getByRole("textbox", { name: "Document title" })).toHaveAttribute(
      "contenteditable",
      "false",
    );
    await expect(meiBody).toHaveAttribute("contenteditable", "false");

    await expect(rail).toHaveCount(0);
    await expect(meiBody.locator('[role="mark"]')).toHaveCount(0);

    // 4. Leen clicks Undo -> subtree restores AND Mei seamlessly resumes editing WITHOUT reloading!
    await undoToast.getByRole("button", { name: /Undo/ }).click();

    await expect(meiPage.locator('[data-slot="document-deleted-banner"]')).toHaveCount(0);
    await expect(meiBody).toHaveAttribute("contenteditable", "true");
    await expect(meiPage.getByRole("textbox", { name: "Document title" })).toHaveAttribute(
      "contenteditable",
      "true",
    );

    await meiBody.click();
    await expect(rail).toContainText("Confirm drill date");
    await expect(meiBody.locator('[role="mark"]')).toHaveText("Initial");
    await meiPage.keyboard.press("End");
    await meiPage.keyboard.type(" Resumed seamlessly after undo.");
    await expect(meiBody).toContainText("Resumed seamlessly after undo.");

    // Verify Leen sees Mei's post-undo live edit on "Safari drill notes".
    await leenPage.getByRole("button", { name: "Expand Checkout runbook", exact: true }).click();
    await leenPage
      .getByRole("tree", { name: "Document tree" })
      .getByRole("button", { name: "Safari drill notes, new comments", exact: true })
      .click();
    await expect(leenPage.getByRole("textbox", { name: "Document body" })).toContainText(
      "Resumed seamlessly after undo.",
    );

    await meiPage
      .locator(`[data-slot="document-tree-row"][data-document-id="${drillId}"]`)
      .click({ button: "right" });
    const pin = meiPage.getByRole("menuitemcheckbox", { name: "Available offline" });
    if (!(await pin.isChecked())) await pin.click();
    await expect(pin).toBeChecked();
    await meiPage.keyboard.press("Escape");
    await meiPage.context().setOffline(true);
    await rail.getByRole("textbox", { name: "Reply" }).pressSequentially("Offline drill note");
    await rail.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(rail).toContainText("Sends when you are online");
    const changeDrill = (type: string) =>
      ownerClient.mutate({ mutationId: crypto.randomUUID(), type, payload: { id: drillId } });
    await changeDrill("documents.delete");
    await meiPage.context().setOffline(false);
    const returned = meiPage.getByRole("region", { name: "Your comment was not posted" });
    await expect(returned).toContainText("Offline drill note", { timeout: 20000 });
    await meiPage.bringToFront();
    await meiPage.context().grantPermissions(["clipboard-write", "clipboard-read"]);
    await returned.getByRole("button", { name: "Copy text" }).click();
    expect(await meiPage.evaluate(() => navigator.clipboard.readText())).toBe("Offline drill note");
    await changeDrill("documents.restore");
    await expect(rail.getByRole("textbox", { name: "Reply" })).toContainText("Offline drill note");

    // 5. Set up Trash items:
    //    - Mei deletes "Release checklist" (child of "Q4 launch") first,
    //    - Then Leen deletes "Q4 launch" (3 remaining nested Documents),
    //    - Leen deletes "Vendor contacts",
    //    - Mei deletes "Old refund flow" (1 nested Document).
    await memberClient.mutate({
      mutationId: crypto.randomUUID(),
      type: "documents.delete",
      payload: { id: releaseChecklistId },
    });
    await ownerClient.mutate({
      mutationId: crypto.randomUUID(),
      type: "documents.delete",
      payload: { id: q4LaunchId },
    });
    await ownerClient.mutate({
      mutationId: crypto.randomUUID(),
      type: "documents.delete",
      payload: { id: vendorContactsId },
    });
    await memberClient.mutate({
      mutationId: crypto.randomUUID(),
      type: "documents.delete",
      payload: { id: oldRefundFlowId },
    });

    // 6. Mei opens Trash: sees Restore on her own deletions ("Release checklist", "Old refund flow")
    //    and "Leen or the Owner can restore" on Leen's deletions ("Q4 launch", "Vendor contacts").
    await meiPage.locator('[data-slot="document-tree-trash"]').click();
    await expect(meiPage.locator('[data-slot="documents-trash-view"]')).toBeVisible();

    const q4Row = meiPage.locator(
      `[data-slot="document-trash-row"][data-document-id="${q4LaunchId}"]`,
    );
    await expect(q4Row).toContainText("Q4 launch");
    await expect(q4Row).toContainText("With 3 nested Documents");
    await expect(q4Row.locator('[data-slot="document-trash-who"]')).toHaveText(
      "Leen or the Owner can restore",
    );
    await expect(q4Row.locator('[data-slot="document-trash-restore"]')).toHaveCount(0);

    const vendorRow = meiPage.locator(
      `[data-slot="document-trash-row"][data-document-id="${vendorContactsId}"]`,
    );
    await expect(vendorRow).toContainText("Vendor contacts");
    await expect(vendorRow.locator('[data-slot="document-trash-who"]')).toHaveText(
      "Leen or the Owner can restore",
    );

    const oldRefundRow = meiPage.locator(
      `[data-slot="document-trash-row"][data-document-id="${oldRefundFlowId}"]`,
    );
    await expect(oldRefundRow).toContainText("Old refund flow");
    await expect(oldRefundRow).toContainText("With 1 nested Document");
    await expect(oldRefundRow.locator('[data-slot="document-trash-restore"]')).toBeVisible();

    // 7. Mei restores "Release checklist" while its former parent "Q4 launch" is deleted:
    //    moves to top level AND displays the exact DD-0077 restore notice toast!
    const releaseRow = meiPage.locator(
      `[data-slot="document-trash-row"][data-document-id="${releaseChecklistId}"]`,
    );
    await expect(releaseRow).toContainText("Release checklist");
    await releaseRow.locator('[data-slot="document-trash-restore"]').click();

    await expect(
      meiPage
        .getByRole("tree", { name: "Document tree" })
        .locator(`[data-slot="document-tree-row"][data-document-id="${releaseChecklistId}"]`),
    ).toHaveAttribute("aria-level", "1");

    const restoreNotice = meiPage.locator('[data-slot="task-toast"]');
    await expect(restoreNotice).toBeVisible();
    await expect(restoreNotice).toHaveText(
      "Release checklist is back at the top level. Its former parent, Q4 launch, was deleted.",
    );

    // Capture `DeskWorkspaceDocuments` `trash` state design screenshots (2x light & dark)!
    await captureTrashDesign(meiPage);

    // 8. Guest opens Trash: sees Deleted Documents list, ZERO Restore buttons, ZERO member hint!
    const guestPage = await openAuthedPage(guest.sessionToken, runbookUrl.href);
    await guestPage.locator('[data-slot="document-tree-trash"]').click();
    await expect(guestPage.locator('[data-slot="documents-trash-view"]')).toBeVisible();
    await expect(guestPage.locator('[data-slot="document-trash-row"]')).toHaveCount(3);
    await expect(guestPage.locator('[data-slot="document-trash-restore"]')).toHaveCount(0);
    await expect(guestPage.locator('[data-slot="document-trash-who"]')).toHaveCount(0);

    // 9. Workspace Owner (Leen) CAN restore Mei's deletion ("Old refund flow") including its nested child!
    await leenPage.locator('[data-slot="document-tree-trash"]').click();
    const ownerOldRefundRow = leenPage.locator(
      `[data-slot="document-trash-row"][data-document-id="${oldRefundFlowId}"]`,
    );
    await expect(ownerOldRefundRow.locator('[data-slot="document-trash-restore"]')).toBeVisible();
    await ownerOldRefundRow.locator('[data-slot="document-trash-restore"]').click();

    await expect(
      leenPage
        .getByRole("tree", { name: "Document tree" })
        .locator(`[data-slot="document-tree-row"][data-document-id="${oldRefundFlowId}"]`),
    ).toBeVisible();
  } finally {
    await Promise.allSettled(contexts.map((ctx) => ctx.close()));
    await site.dispose();
  }
});
