import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  GET_DOCUMENT_QUERY,
  createDocumentId,
  documentShortIdFromId,
  workspaceDocumentSchema,
} from "../../contexts/documents/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { workspacePageRow } from "./web-shell-page.ts";

// End-to-end acceptance tests for Workspace Documents tab (SIGO-792, ADR-0069, Decision 0077):
// empty state, top-level & nested creation, two-context concurrent editing of body + title,
// live remote carets/selection/presence avatars, Guest read-only, link open + tree expand + slug rewrite,
// initial CLI/server title seeding, and `empty`/`editing` design screenshots.

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
});

async function captureDocumentDesign(page: Page, state: "empty" | "editing") {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /(?:^| )dark(?: |$)/ : /^(?!.*\bdark\b)/,
    );
    await recordDesignShot(page, {
      board: "DeskWorkspaceDocuments",
      state: { platform: "web", state },
      theme,
    });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("Documents tab empty state, nested tree, live co-editing, presence, Guest read-only, links, and title seeding", async ({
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
      body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
    });
    expect(createdWs.status).toBe(201);
    const workspace = workspaceSchema.parse(await createdWs.json());
    await addWorkspaceMember(d1, workspace.id, member, { role: "member", invitedBy: owner });
    await addWorkspaceMember(d1, workspace.id, guest, { role: "guest", invitedBy: owner });

    const baseUrl = new URL("/", site.webOrigin);
    baseUrl.searchParams.set("service", service.origin.origin);
    baseUrl.searchParams.set("workspaces", workspace.id);

    // 1. Open Workspace as Owner -> Documents tab is always visible -> shows empty state.
    const leenPage = await openAuthedPage(owner.sessionToken, baseUrl.href);
    const documentsRow = workspacePageRow(leenPage, "Documents");
    await expect(documentsRow).toBeVisible();
    await documentsRow.click();

    await expect(leenPage.getByRole("heading", { name: "Write it down once" })).toBeVisible();
    await expect(
      leenPage.getByText("Plans, steps and decisions that everyone can edit and Bots read first."),
    ).toBeVisible();
    // The empty page has the button, so the title row does not repeat it.
    await expect(leenPage.locator('[data-slot="documents-empty-create"]')).toBeVisible();
    await expect(leenPage.locator('[data-slot="workspace-new-document-button"]')).toHaveCount(0);
    await expect(leenPage.locator('[data-slot="document-tree-new"]')).toBeVisible();
    await expect(leenPage.locator('[data-slot="document-tree-trash"]')).toBeVisible();
    await captureDocumentDesign(leenPage, "empty");

    // 2. Create top-level Document "Payments", then child "Checkout runbook", then grandchild "Safari drill notes".
    await leenPage.locator('[data-slot="documents-empty-create"]').click();
    const titleBox = leenPage.getByRole("textbox", { name: "Document title" });
    const bodyBox = leenPage.getByRole("textbox", { name: "Document body" });
    await expect(titleBox).toBeVisible();
    await titleBox.click();
    await leenPage.keyboard.type("Payments");
    await expect(
      leenPage
        .getByRole("tree", { name: "Document tree" })
        .getByRole("treeitem", { name: /Payments/ }),
    ).toBeVisible();
    await expect(leenPage.locator('[data-slot="workspace-new-document-button"]')).toBeVisible();

    // Add child Document inside "Payments".
    await leenPage.getByRole("button", { name: "Add a Document inside Payments" }).click();
    await expect(titleBox).toBeVisible();
    await titleBox.click();
    await leenPage.keyboard.type("Checkout runbook");
    await leenPage.keyboard.press("Enter");
    await expect(bodyBox).toBeFocused();
    await leenPage.keyboard.type("Steps to ship and roll back the Safari checkout flow.");

    await expect(
      leenPage.getByRole("navigation", { name: "Breadcrumb" }).getByText("Checkout runbook"),
    ).toBeVisible();

    // Add grandchild Document inside "Checkout runbook".
    await leenPage.getByRole("button", { name: "Add a Document inside Checkout runbook" }).click();
    await titleBox.click();
    await leenPage.keyboard.type("Safari drill notes");

    // Return to "Checkout runbook" and verify its canonical URL slug + shortId.
    await leenPage
      .getByRole("tree", { name: "Document tree" })
      .getByRole("button", { name: "Checkout runbook", exact: true })
      .click();
    await expect(titleBox).toHaveText("Checkout runbook");
    await expect(leenPage).toHaveURL(/document=checkout-runbook-[0-9a-f]{12}/);
    const runbookUrl = leenPage.url();
    const runbookRef = new URL(runbookUrl).searchParams.get("document") ?? "";
    const runbookShortId = runbookRef.split("-").at(-1) ?? "";
    expect(runbookShortId).toMatch(/^[0-9a-f]{12}$/);

    // 3. Open the exact same Document in a second browser context as Member (Mei).
    const meiPage = await openAuthedPage(member.sessionToken, runbookUrl);
    const meiTitle = meiPage.getByRole("textbox", { name: "Document title" });
    const meiBody = meiPage.getByRole("textbox", { name: "Document body" });
    await expect(meiTitle).toHaveText("Checkout runbook");
    await expect(meiBody).toContainText("Steps to ship and roll back the Safari checkout flow.");

    // Place Mei's selection inside the body so Leen sees Mei's presence avatar, caret, name tag, and selection wash!
    await meiBody.click();
    await meiPage.keyboard.down("Shift");
    for (let i = 0; i < 5; i += 1) await meiPage.keyboard.press("ArrowLeft");
    await meiPage.keyboard.up("Shift");

    await expect(leenPage.locator('[data-slot="document-presence-stack"]')).toBeVisible();
    await expect(
      leenPage.locator('[data-slot="document-presence-avatar"][data-presence-name="Mei"]'),
    ).toBeVisible();
    await expect(leenPage.locator(".sigo-collab-caret")).toBeVisible();
    await expect(leenPage.locator(".sigo-collab-caret-label")).toContainText("Mei");
    await expect(leenPage.locator(".sigo-collab-selection")).toBeVisible();
    await captureDocumentDesign(leenPage, "editing");

    // 4. Concurrent edits to BOTH the same body block AND the title -> both sides preserved, no conflict dialog.
    await meiPage.keyboard.press("ArrowRight");
    await bodyBox.getByText("Steps to ship").click({ position: { x: 2, y: 10 } });

    await Promise.all([
      leenPage.keyboard.type("LEEN-PREFIX ", { delay: 15 }),
      meiPage.keyboard.type(" [mei-tail]", { delay: 15 }),
    ]);

    await expect(bodyBox).toContainText("LEEN-PREFIX");
    await expect(bodyBox).toContainText("[mei-tail]");
    await expect(meiBody).toContainText("LEEN-PREFIX");
    await expect(meiBody).toContainText("[mei-tail]");

    // Simultaneously edit the title from both contexts.
    await titleBox.click({ position: { x: 2, y: 16 } });
    await meiTitle.click();

    await Promise.all([
      leenPage.keyboard.type("2026 ", { delay: 15 }),
      meiPage.keyboard.type(" v2", { delay: 15 }),
    ]);

    await expect(
      leenPage
        .getByRole("navigation", { name: "Breadcrumb" })
        .getByText("2026 Checkout runbook v2", { exact: true }),
    ).toBeVisible();
    await expect(
      meiPage
        .getByRole("navigation", { name: "Breadcrumb" })
        .getByText("2026 Checkout runbook v2", { exact: true }),
    ).toBeVisible();
    await expect(titleBox).toContainText("2026");
    await expect(titleBox).toContainText("Checkout runbook v2");
    await expect(meiTitle).toContainText("2026");
    await expect(meiTitle).toContainText("Checkout runbook v2");
    await expect(
      leenPage
        .getByRole("tree", { name: "Document tree" })
        .getByRole("treeitem", { name: /2026 Checkout runbook v2/ }),
    ).toBeVisible();
    await expect(leenPage).toHaveURL(
      new RegExp(`document=2026-checkout-runbook-v2-${runbookShortId}`),
    );
    await expect(leenPage.getByRole("dialog")).toHaveCount(0);

    // Wait for `BodySettled` (2s idle) and confirm derived content + updated title in `WorkspaceStore`.
    const ownerClient = createWorkspaceHttpClient({
      serviceOrigin: service.origin.origin,
      workspaceId: workspace.id,
      getToken: () => owner.sessionToken,
    });
    const listAfter = (await ownerClient.query({ type: "documents.list", payload: null }))
      .result as { id: string; shortId: string; title: string }[];
    const runbookMeta = listAfter.find((doc) => doc.shortId === runbookShortId);
    expect(runbookMeta).toBeDefined();
    await expect
      .poll(
        async () => {
          const res = await ownerClient.query({
            type: GET_DOCUMENT_QUERY,
            payload: runbookMeta!.id,
          });
          return workspaceDocumentSchema.parse(res.result);
        },
        { timeout: 10_000 },
      )
      .toMatchObject({
        title: "2026 Checkout runbook v2",
        markdown: expect.stringContaining("LEEN-PREFIX"),
      });

    // 5. Opening the old pre-rename slug link in a fresh browser context resolves by shortId,
    //    auto-expands parent "Payments", selects the Document, and rewrites the URL slug.
    const oldLinkUrl = new URL("/", site.webOrigin);
    oldLinkUrl.searchParams.set("service", service.origin.origin);
    oldLinkUrl.searchParams.set("workspaces", workspace.id);
    oldLinkUrl.searchParams.set("document", `checkout-runbook-${runbookShortId}`);

    const freshPage = await openAuthedPage(owner.sessionToken, oldLinkUrl.href);
    await expect(
      freshPage
        .getByRole("navigation", { name: "Breadcrumb" })
        .getByText("2026 Checkout runbook v2", { exact: true }),
    ).toBeVisible();
    await expect(freshPage.getByRole("textbox", { name: "Document title" })).toContainText(
      "Checkout runbook v2",
    );
    await expect(freshPage).toHaveURL(
      new RegExp(`document=2026-checkout-runbook-v2-${runbookShortId}`),
    );
    await expect(
      freshPage
        .getByRole("tree", { name: "Document tree" })
        .getByRole("treeitem", { name: /2026 Checkout runbook v2/ }),
    ).toHaveAttribute("aria-selected", "true");

    // 6. Guest sees read-only editor, Read-only badge, and cannot create Documents.
    const guestPage = await openAuthedPage(guest.sessionToken, oldLinkUrl.href);
    await expect(guestPage.locator('[data-slot="document-readonly-badge"]')).toBeVisible();
    await expect(guestPage.getByRole("textbox", { name: "Document title" })).toHaveAttribute(
      "contenteditable",
      "false",
    );
    await expect(guestPage.getByRole("textbox", { name: "Document body" })).toHaveAttribute(
      "contenteditable",
      "false",
    );
    await expect(guestPage.locator('[data-slot="workspace-new-document-button"]')).toHaveCount(0);
    await expect(guestPage.locator('[data-slot="document-tree-new"]')).toHaveCount(0);

    // 7. Server/CLI-created Document with initial `documents.title` seeds the `title` fragment on first Web open.
    const cliDocId = createDocumentId();
    const cliShortId = documentShortIdFromId(cliDocId);
    await ownerClient.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_DOCUMENT_MUTATION,
      payload: { id: cliDocId, title: "CLI Seeded Runbook" },
    });
    const cliUrl = new URL("/", site.webOrigin);
    cliUrl.searchParams.set("service", service.origin.origin);
    cliUrl.searchParams.set("workspaces", workspace.id);
    cliUrl.searchParams.set("document", `cli-seeded-runbook-${cliShortId}`);
    await freshPage.goto(cliUrl.href);
    await expect(freshPage.getByRole("textbox", { name: "Document title" })).toHaveText(
      "CLI Seeded Runbook",
    );
    // Wait briefly to ensure no empty-title overwrite clears the seeded title.
    await freshPage.waitForTimeout(400);
    await expect(freshPage.getByRole("textbox", { name: "Document title" })).toHaveText(
      "CLI Seeded Runbook",
    );
  } finally {
    await Promise.allSettled(contexts.map((ctx) => ctx.close()));
    await site.dispose();
  }
});
