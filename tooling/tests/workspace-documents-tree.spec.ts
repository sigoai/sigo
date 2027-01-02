import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  createDocumentId,
  documentLinkReference,
  documentShortIdFromId,
} from "../../contexts/documents/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

// End-to-end acceptance tests for SIGO-793 (Document tree drag-and-drop, cycle rollback,
// offline move replay, persisted expand state, icon setting, row context menu, and `tree-menu` shot).

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
});

async function captureTreeMenuDesign(page: Page) {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /(?:^| )dark(?: |$)/ : /^(?!.*\bdark\b)/,
    );
    await recordDesignShot(page, {
      board: "DeskWorkspaceDocuments",
      state: { platform: "web", state: "tree-menu" },
      theme,
    });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

async function dispatchHtml5Drag(
  source: Locator,
  target: Locator,
  ratio: number,
  options?: { readonly finishDrop?: boolean },
): Promise<void> {
  const sourceHandle = await source.elementHandle();
  const targetHandle = await target.elementHandle();
  if (!sourceHandle || !targetHandle) {
    throw new Error("Expected both drag source and target elements to exist.");
  }
  const finishDrop = options?.finishDrop ?? true;
  await sourceHandle.evaluate(
    (src, { tgt, dropRatio, doDrop }) => {
      const dataTransfer = new DataTransfer();
      const targetRect = tgt.getBoundingClientRect();
      const clientX = targetRect.left + targetRect.width / 2;
      const clientY = targetRect.top + targetRect.height * dropRatio;

      src.dispatchEvent(
        new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }),
      );
      tgt.dispatchEvent(
        new DragEvent("dragover", {
          bubbles: true,
          cancelable: true,
          clientX,
          clientY,
          dataTransfer,
        }),
      );
      if (doDrop) {
        tgt.dispatchEvent(
          new DragEvent("drop", {
            bubbles: true,
            cancelable: true,
            clientX,
            clientY,
            dataTransfer,
          }),
        );
        src.dispatchEvent(
          new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer }),
        );
      }
    },
    { tgt: targetHandle, dropRatio: ratio, doDrop: finishDrop },
  );
}

async function finishHtml5Drag(source: Locator): Promise<void> {
  await source.evaluate((src) => {
    src.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true }));
  });
}

function treeRow(page: Page, docId: string): Locator {
  return page.locator(`[data-slot="document-tree-row"][data-document-id="${docId}"]`);
}

test("Document tree drag-and-drop, cycle rollback, offline replay, expand persistence, icons, and row context menu", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const site = await startAccountSite();
  const contexts: BrowserContext[] = [];

  async function openAuthedContext(sessionToken: string, url: string) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
      permissions: ["clipboard-read", "clipboard-write"],
    });
    contexts.push(context);
    const page = await context.newPage();
    await signInAs(page, site.service, sessionToken);
    await page.goto(url);
    return { context, page };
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
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    expect(createdWs.status).toBe(201);
    const workspace = workspaceSchema.parse(await createdWs.json());
    await addWorkspaceMember(d1, workspace.id, member, { role: "member", invitedBy: owner });

    const ownerClient = createWorkspaceHttpClient({
      serviceOrigin: service.origin.origin,
      workspaceId: workspace.id,
      getToken: () => owner.sessionToken,
    });

    async function seedDoc(input: {
      title: string;
      parentId?: string;
      icon?: string;
      sortKey: string;
    }): Promise<string> {
      const id = createDocumentId();
      await ownerClient.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_DOCUMENT_MUTATION,
        payload: { id, ...input },
      });
      return id;
    }

    // Seed tree matching `DeskWorkspaceDocuments` `tree-menu` layout.
    const gettingStartedId = await seedDoc({ title: "Getting started", sortKey: "a1" });
    const paymentsId = await seedDoc({ title: "Payments", icon: "credit-card", sortKey: "b1" });
    const runbookId = await seedDoc({
      title: "Checkout runbook",
      parentId: paymentsId,
      icon: "book-open",
      sortKey: "a1",
    });
    const drillNotesId = await seedDoc({
      title: "Safari drill notes",
      parentId: runbookId,
      sortKey: "a1",
    });
    const refundPolicyId = await seedDoc({
      title: "Refund policy",
      parentId: paymentsId,
      sortKey: "b1",
    });
    const incidentLogId = await seedDoc({
      title: "Incident log",
      parentId: paymentsId,
      sortKey: "c1",
    });
    const postmortemId = await seedDoc({
      title: "Postmortem",
      parentId: incidentLogId,
      sortKey: "a1",
    });
    const architectureId = await seedDoc({ title: "Architecture", sortKey: "c1" });
    await seedDoc({ title: "Storage", parentId: architectureId, sortKey: "a1" });
    const onboardingId = await seedDoc({ title: "Onboarding", sortKey: "d1" });

    const runbookUrl = new URL("/", site.webOrigin);
    runbookUrl.searchParams.set("service", service.origin.origin);
    runbookUrl.searchParams.set("workspaces", workspace.id);
    runbookUrl.searchParams.set(
      "document",
      documentLinkReference({
        shortId: documentShortIdFromId(runbookId),
        title: "Checkout runbook",
      }),
    );

    const { page: leenPage } = await openAuthedContext(owner.sessionToken, runbookUrl.href);
    const { context: meiContext, page: meiPage } = await openAuthedContext(
      member.sessionToken,
      runbookUrl.href,
    );

    // Wait for tree to hydrate on both clients and expand Checkout runbook so Safari drill notes is visible.
    await expect(treeRow(leenPage, runbookId)).toBeVisible();
    await expect(treeRow(meiPage, runbookId)).toBeVisible();
    await leenPage.getByRole("button", { name: "Expand Checkout runbook" }).click();
    await expect(treeRow(leenPage, drillNotesId)).toBeVisible();
    await expect(leenPage.locator('[data-slot="document-icon-tile"]')).toHaveAttribute(
      "data-icon-id",
      "book-open",
    );

    // 1. Open row context menu on "Refund policy" via `...` button (matches `tree-menu` design state).
    const refundRow = treeRow(leenPage, refundPolicyId);
    await refundRow.hover();
    await refundRow.getByRole("button", { name: "More actions for Refund policy" }).click();
    const rowMenu = leenPage.locator('[data-slot="document-row-menu"]');
    await expect(rowMenu).toBeVisible();
    await expect(rowMenu.getByRole("menuitem", { name: "Rename" })).toBeVisible();
    await expect(rowMenu.getByRole("menuitem", { name: "Add Document inside" })).toBeVisible();
    await expect(rowMenu.getByRole("menuitem", { name: "Move to…" })).toBeVisible();
    await expect(rowMenu.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
    await expect(rowMenu.getByRole("menuitem", { name: "Set icon" })).toBeVisible();
    await expect(
      rowMenu.getByRole("menuitemcheckbox", { name: "Available offline" }),
    ).toHaveAttribute("aria-checked", "false");
    await expect(rowMenu.getByRole("menuitem", { name: "Delete" })).toBeVisible();
    // Row with open menu shows `...` (not `+`), while selected row keeps `+`.
    await expect(
      refundRow.getByRole("button", { name: "Add a Document inside Refund policy" }),
    ).toHaveCount(0);
    await expect(
      treeRow(leenPage, runbookId).getByRole("button", {
        name: "Add a Document inside Checkout runbook",
      }),
    ).toBeVisible();

    await captureTreeMenuDesign(leenPage);

    // 2. Test row menu actions: Copy link, Set icon, Move to… (cycle targets disabled), Rename, Add inside.
    await rowMenu.getByRole("menuitem", { name: "Copy link" }).click();
    await expect(leenPage.locator('[data-slot="task-toast"]')).toContainText(
      "Copied link to Refund policy",
    );
    await expect(rowMenu).toHaveCount(0);

    // Set icon via right-click context menu and verify sync to Mei + clickable icon tile in editor.
    await refundRow.click({ button: "right" });
    await expect(rowMenu).toBeVisible();
    await expect(rowMenu).toHaveAttribute("data-document-id", refundPolicyId);
    await rowMenu.getByRole("menuitem", { name: "Set icon" }).click();
    const iconDialog = leenPage.locator('[data-slot="document-icon-dialog"]');
    await expect(iconDialog).toBeVisible({ timeout: 10_000 });
    await iconDialog.locator('[data-icon-id="shield"]').click();
    await expect(iconDialog).toHaveCount(0);

    // Open Refund policy on Mei's page and verify the shield icon synced and tile opens picker.
    await treeRow(meiPage, refundPolicyId)
      .getByRole("button", { name: "Refund policy", exact: true })
      .click();
    await expect(meiPage.locator('[data-slot="document-icon-tile"]')).toHaveAttribute(
      "data-icon-id",
      "shield",
    );
    await meiPage.locator('[data-slot="document-icon-tile"]').click();
    await expect(meiPage.locator('[data-slot="document-icon-dialog"]')).toBeVisible();
    await meiPage.keyboard.press("Escape");

    // Rename action opens Document and focuses title textbox.
    await refundRow.click({ button: "right" });
    await rowMenu.getByRole("menuitem", { name: "Rename" }).click();
    await expect(leenPage.getByRole("textbox", { name: "Document title" })).toBeFocused();

    // Move to… disables self and descendants.
    await treeRow(leenPage, paymentsId).click({ button: "right" });
    await rowMenu.getByRole("menuitem", { name: "Move to…" }).click();
    const moveDialog = leenPage.locator('[data-slot="document-move-dialog"]');
    await expect(moveDialog).toBeVisible();
    await expect(moveDialog.locator(`[data-move-target="${paymentsId}"]`)).toBeDisabled();
    await expect(moveDialog.locator(`[data-move-target="${runbookId}"]`)).toBeDisabled();
    await expect(moveDialog.locator(`[data-move-target="${drillNotesId}"]`)).toBeDisabled();
    await expect(moveDialog.locator(`[data-move-target="${onboardingId}"]`)).toBeEnabled();
    await leenPage.keyboard.press("Escape");

    // 3. Drag-and-drop: hover self/descendant shows invalid drop target and refuses drop.
    await dispatchHtml5Drag(treeRow(leenPage, paymentsId), treeRow(leenPage, drillNotesId), 0.5, {
      finishDrop: false,
    });
    await expect(treeRow(leenPage, drillNotesId)).toHaveAttribute("data-drop-invalid", "true");
    await finishHtml5Drag(treeRow(leenPage, paymentsId));
    await expect(treeRow(leenPage, paymentsId)).toHaveAttribute("aria-level", "1");

    // 4. Drag-and-drop sibling reorder: drag Onboarding before Getting started -> both clients update.
    await dispatchHtml5Drag(
      treeRow(leenPage, onboardingId),
      treeRow(leenPage, gettingStartedId),
      0.1,
    );
    for (const page of [leenPage, meiPage]) {
      await expect
        .poll(async () => {
          const ids = await page
            .locator('[data-slot="document-tree-row"][aria-level="1"]')
            .evaluateAll((els) => els.map((el) => el.getAttribute("data-document-id")));
          return ids.slice(0, 2);
        })
        .toEqual([onboardingId, gettingStartedId]);
    }

    // 5. Drag-and-drop nesting carrying subtree: drag Incident log (with Postmortem) inside Architecture.
    await dispatchHtml5Drag(
      treeRow(leenPage, incidentLogId),
      treeRow(leenPage, architectureId),
      0.5,
    );
    await expect(treeRow(leenPage, incidentLogId)).toHaveAttribute("aria-level", "2");
    await leenPage.getByRole("button", { name: "Expand Incident log" }).click();
    await expect(treeRow(leenPage, postmortemId)).toHaveAttribute("aria-level", "3");
    // Mei sees Incident log nested under Architecture after expanding Architecture.
    await meiPage.getByRole("button", { name: "Expand Architecture" }).click();
    await expect(treeRow(meiPage, incidentLogId)).toHaveAttribute("aria-level", "2");

    // 6. Persisted expand/collapse state survives page reload on this device.
    await leenPage.getByRole("button", { name: "Collapse Architecture" }).click();
    await expect(treeRow(leenPage, incidentLogId)).toHaveCount(0);
    await leenPage.reload();
    await expect(treeRow(leenPage, paymentsId)).toHaveAttribute("aria-expanded", "true");
    await expect(treeRow(leenPage, architectureId)).toHaveAttribute("aria-expanded", "false");
    await expect(treeRow(leenPage, incidentLogId)).toHaveCount(0);

    // 7. Offline move replays on reconnect and syncs to Leen.
    //    Per ADR-0069 / SIGO-800, offline tree lists only Documents kept on this device: mark targets Available offline first.
    for (const docId of [gettingStartedId, onboardingId, architectureId]) {
      const syncDone = meiPage.waitForResponse(
        (res) => res.url().includes(`/rooms/document-body%3A${docId}/sync`) && res.status() === 200,
      );
      await treeRow(meiPage, docId).click({ button: "right" });
      const pinToggle = meiPage
        .locator('[data-slot="document-row-menu"]')
        .getByRole("menuitemcheckbox", { name: "Available offline" });
      await pinToggle.click();
      await expect(pinToggle).toHaveAttribute("aria-checked", "true");
      await meiPage.keyboard.press("Escape");
      await syncDone;
    }

    await meiContext.setOffline(true);
    await treeRow(meiPage, gettingStartedId).click({ button: "right" });
    await meiPage
      .locator('[data-slot="document-row-menu"]')
      .getByRole("menuitem", { name: "Move to…" })
      .click();
    await meiPage
      .locator('[data-slot="document-move-dialog"]')
      .locator(`[data-move-target="${onboardingId}"]`)
      .click();
    await expect(treeRow(meiPage, gettingStartedId)).toHaveAttribute("aria-level", "2");

    await meiContext.setOffline(false);
    await leenPage.getByRole("button", { name: "Expand Onboarding" }).click();
    await expect(treeRow(leenPage, gettingStartedId)).toHaveAttribute("aria-level", "2");

    // 8. Concurrent cycle move: Mei goes offline, Leen moves Architecture under Onboarding,
    //    stale Mei moves Onboarding under Architecture -> on reconnect Mei gets rejected toast + rollback!
    await meiContext.setOffline(true);
    // Leen (online) nests Architecture under Onboarding.
    await dispatchHtml5Drag(
      treeRow(leenPage, architectureId),
      treeRow(leenPage, onboardingId),
      0.5,
    );
    await expect(treeRow(leenPage, architectureId)).toHaveAttribute("aria-level", "2");

    // Wait briefly to guarantee Leen's move committed on server before Mei reconnects.
    await expect
      .poll(async () => {
        const res = await ownerClient.query({ type: "documents.list", payload: null });
        const list = res.result as { id: string; parentId: string | null }[];
        return list.find((doc) => doc.id === architectureId)?.parentId;
      })
      .toBe(onboardingId);

    // Mei (offline, stale tree) tries to move Onboarding inside Architecture.
    await treeRow(meiPage, onboardingId).click({ button: "right" });
    await meiPage
      .locator('[data-slot="document-row-menu"]')
      .getByRole("menuitem", { name: "Move to…" })
      .click();
    await meiPage
      .locator('[data-slot="document-move-dialog"]')
      .locator(`[data-move-target="${architectureId}"]`)
      .click();
    // Optimistically nested on Mei while offline.
    await expect(treeRow(meiPage, onboardingId)).toHaveAttribute("aria-level", "2");

    // Reconnect Mei: server rejects cycle, Mei rolls back to latest position and sees clear toast!
    await meiContext.setOffline(false);
    await expect(meiPage.locator('[data-slot="task-toast"]')).toContainText(
      "Could not move Document inside itself or one of its nested Documents",
      { timeout: 15_000 },
    );
    await expect(treeRow(meiPage, onboardingId)).toHaveAttribute("aria-level", "1");
    await expect(treeRow(meiPage, architectureId)).toHaveAttribute("aria-level", "2");
  } finally {
    await Promise.allSettled(contexts.map((ctx) => ctx.close()));
    await site.dispose();
  }
});
