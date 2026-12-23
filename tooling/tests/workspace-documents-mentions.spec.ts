import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  GET_DOCUMENT_QUERY,
  SET_DOCUMENT_ICON_MUTATION,
  createDocumentId,
  documentLinkReference,
  workspaceDocumentSchema,
} from "../../contexts/documents/src/contract.ts";
import { CREATE_TASK_MUTATION, UPDATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  CREATE_PROJECT_MUTATION,
  projectLinkReference,
  workspaceProjectSchema,
  workspaceSchema,
} from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

// End-to-end acceptance tests for inline `@` mention chips & `document_backlinks` (SIGO-799, ADR-0069, Decision 0077):
// - `@` mention picker (`mention` 2x light & dark design shots) grouped into People, Tasks, Documents, Projects
// - Live sync across 2 contexts for all 4 chip kinds, live title/status updates, and click navigation
// - Deleted target rendering (`Deleted` muted state) and live recovery on Restore
// - Mention chips inside Task descriptions and Project briefs writing to `document_backlinks` on `BodySettled`
// - Backlinks section (`backlinks` 2x light & dark design shots), click navigation, immediate soft-delete hiding & restore
// - Canonical Sigo GFM link serialization in derived Markdown

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
});

async function captureDocumentDesign(page: Page, state: "mention" | "backlinks") {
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

test("Documents mention picker, live mention chips, deleted states, Backlinks, and design shots", async ({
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
      body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
    });
    expect(createdWs.status).toBe(201);
    const workspace = workspaceSchema.parse(await createdWs.json());
    await addWorkspaceMember(d1, workspace.id, member, { role: "member", invitedBy: owner });

    const ownerClient = createWorkspaceHttpClient({
      serviceOrigin: service.origin.origin,
      workspaceId: workspace.id,
      getToken: () => owner.sessionToken,
    });

    // Seed Workspace entities: Project, Task, and Documents matching DeskWorkspaceDocuments.
    const projectId = crypto.randomUUID();
    const projectRes = await ownerClient.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_PROJECT_MUTATION,
      payload: {
        id: projectId,
        name: "Safari checkout",
        summary: "Safari checkout rollout",
        status: "in_progress",
        briefMarkdown: "Brief:",
      },
    });
    const project = workspaceProjectSchema.parse(
      (projectRes.result as { project: unknown }).project,
    );

    const taskId = crypto.randomUUID();
    await ownerClient.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_TASK_MUTATION,
      payload: {
        id: taskId,
        title: "Safari pay button",
        statusId: "status_in_progress",
        projectId,
      },
    });

    const paymentsDocId = createDocumentId();
    const runbookDocId = createDocumentId();
    const incidentDocId = createDocumentId();
    const refundDocId = createDocumentId();

    await ownerClient.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_DOCUMENT_MUTATION,
      payload: { id: paymentsDocId, title: "Payments" },
    });
    await ownerClient.mutate({
      mutationId: crypto.randomUUID(),
      type: SET_DOCUMENT_ICON_MUTATION,
      payload: { id: paymentsDocId, icon: "credit-card" },
    });
    const runbookCreated = (
      await ownerClient.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_DOCUMENT_MUTATION,
        payload: { id: runbookDocId, title: "Checkout runbook", parentId: paymentsDocId },
      })
    ).result as { document: { id: string; shortId: string; title: string } };
    await ownerClient.mutate({
      mutationId: crypto.randomUUID(),
      type: SET_DOCUMENT_ICON_MUTATION,
      payload: { id: runbookDocId, icon: "book-open" },
    });
    const incidentCreated = (
      await ownerClient.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_DOCUMENT_MUTATION,
        payload: { id: incidentDocId, title: "Incident log", parentId: paymentsDocId },
      })
    ).result as { document: { id: string; shortId: string; title: string } };
    const refundCreated = (
      await ownerClient.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_DOCUMENT_MUTATION,
        payload: { id: refundDocId, title: "Refund policy", parentId: paymentsDocId },
      })
    ).result as { document: { id: string; shortId: string; title: string } };

    const makeUrl = (params: Record<string, string>) => {
      const url = new URL("/", site.webOrigin);
      url.searchParams.set("service", service.origin.origin);
      url.searchParams.set("workspaces", workspace.id);
      for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
      }
      return url.href;
    };

    const runbookUrl = makeUrl({ document: documentLinkReference(runbookCreated.document) });
    const leenPage = await openAuthedPage(owner.sessionToken, runbookUrl);
    const meiPage = await openAuthedPage(member.sessionToken, runbookUrl);

    const bodyBox = leenPage.getByRole("textbox", { name: "Document body" });
    const meiBody = meiPage.getByRole("textbox", { name: "Document body" });
    await expect(bodyBox).toBeVisible();
    await expect(meiBody).toBeVisible();

    const mentionMenu = leenPage.getByRole("listbox", { name: "Mention" });

    // 1. Insert all 4 mention chips via `@` picker in Checkout runbook.
    await bodyBox.click();
    await leenPage.keyboard.type(
      "Steps to ship and, when needed, roll back the Safari checkout flow. Owner: ",
    );
    await leenPage.keyboard.type("@Mei");
    await expect(mentionMenu).toBeVisible();
    await expect(mentionMenu.getByRole("group", { name: "People" })).toBeVisible();
    await leenPage.keyboard.press("Enter");
    await expect(mentionMenu).toBeHidden();

    await leenPage.keyboard.type(". Tracks ");
    await leenPage.keyboard.type("@PAY-1");
    await expect(mentionMenu).toBeVisible();
    await expect(mentionMenu.getByRole("group", { name: "Tasks" })).toBeVisible();
    await leenPage.keyboard.press("Enter");

    await leenPage.keyboard.type("in ");
    await leenPage.keyboard.type("@Safari checkout");
    await expect(mentionMenu).toBeVisible();
    await expect(mentionMenu.getByRole("group", { name: "Projects" })).toBeVisible();
    await leenPage.keyboard.press("Enter");

    await leenPage.keyboard.type("and ");
    await leenPage.keyboard.type("@Refund");
    await expect(mentionMenu).toBeVisible();
    await expect(mentionMenu.getByRole("group", { name: "Documents" })).toBeVisible();
    await leenPage.keyboard.press("Enter");

    // Add a Callout and an open `@` line matching DeskWorkspaceDocuments `mention` state.
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("/callout");
    await expect(leenPage.getByRole("menu", { name: "Insert block" })).toBeVisible();
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("Roll back only with a second person on the call.");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.press("Backspace");

    await leenPage.keyboard.type("Ask @");
    await expect(mentionMenu).toBeVisible();
    await expect(mentionMenu.getByRole("group", { name: "People" })).toBeVisible();
    await expect(mentionMenu.getByRole("group", { name: "Tasks" })).toBeVisible();
    await expect(mentionMenu.getByRole("group", { name: "Documents" })).toBeVisible();
    await expect(mentionMenu.getByRole("group", { name: "Projects" })).toBeVisible();

    // Capture 2x light & dark `mention` design shots.
    await captureDocumentDesign(leenPage, "mention");

    // Keyboard navigation (`ArrowDown`) updates `aria-selected`, `Esc` closes cleanly.
    const options = mentionMenu.getByRole("option");
    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    await leenPage.keyboard.press("ArrowDown");
    await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
    await leenPage.keyboard.press("Escape");
    await expect(mentionMenu).toBeHidden();
    // Clean up `Ask @` draft line.
    for (let i = 0; i < 5; i += 1) await leenPage.keyboard.press("Backspace");

    // 2. Verify all 4 chips synced live to Mei's browser context!
    for (const page of [leenPage, meiPage]) {
      const container = page.getByRole("textbox", { name: "Document body" });
      await expect(
        container.locator('[data-slot="collab-mention-chip"][data-mention-kind="member"]'),
      ).toContainText("@Mei");
      await expect(
        container.locator('[data-slot="collab-mention-chip"][data-mention-kind="task"]'),
      ).toContainText("PAY-1 Safari pay button");
      await expect(
        container.locator('[data-slot="collab-mention-chip"][data-mention-kind="task"]'),
      ).toContainText("In progress");
      await expect(
        container.locator('[data-slot="collab-mention-chip"][data-mention-kind="project"]'),
      ).toContainText("Safari checkout");
      await expect(
        container.locator('[data-slot="collab-mention-chip"][data-mention-kind="document"]'),
      ).toContainText("Refund policy");
    }

    // 3. Verify derived canonical GFM Markdown after `BodySettled`.
    await expect
      .poll(
        async () => {
          const res = await ownerClient.query({
            type: GET_DOCUMENT_QUERY,
            payload: runbookDocId,
          });
          return workspaceDocumentSchema.parse(res.result).markdown;
        },
        { timeout: 12_000 },
      )
      .toEqual(
        expect.stringMatching(
          new RegExp(
            `\\[@Mei\\]\\(sigo://member/${member.accountId}\\)[\\s\\S]*\\(sigo://task/${taskId}\\)[\\s\\S]*\\(sigo://project/${projectId}\\)[\\s\\S]*\\(sigo://document/${refundDocId}\\)`,
          ),
        ),
      );

    // 4. Live Task status & title update propagates to Task chips in both contexts!
    await ownerClient.mutate({
      mutationId: crypto.randomUUID(),
      type: UPDATE_TASK_MUTATION,
      payload: { id: taskId, title: "Safari pay button v2", statusId: "status_accepted" },
    });
    for (const page of [leenPage, meiPage]) {
      const taskChip = page.locator('[data-slot="collab-mention-chip"][data-mention-kind="task"]');
      await expect(taskChip).toContainText("PAY-1 Safari pay button v2");
      await expect(taskChip).toContainText("Accepted");
    }

    // 5. Click navigation on Member, Task, Project, and Document chips.
    await leenPage
      .locator('[data-slot="collab-mention-chip"][data-mention-kind="member"] button')
      .click();
    await expect(leenPage).toHaveURL(/workspaceSettings=members/);
    await expect(leenPage.getByRole("dialog", { name: /Workspace settings/i })).toBeVisible();
    await leenPage.keyboard.press("Escape");
    await expect(leenPage).not.toHaveURL(/workspaceSettings=members/);

    await leenPage
      .locator('[data-slot="collab-mention-chip"][data-mention-kind="task"] button')
      .click();
    await expect(leenPage).toHaveURL(/task=PAY-1/);

    await leenPage.goto(runbookUrl);
    await leenPage
      .locator('[data-slot="collab-mention-chip"][data-mention-kind="project"] button')
      .click();
    await expect(leenPage).toHaveURL(
      new RegExp(`project=${project.shortId}|${projectLinkReference(project)}`),
    );

    await leenPage.goto(runbookUrl);
    await leenPage
      .locator('[data-slot="collab-mention-chip"][data-mention-kind="document"] button')
      .click();
    await expect(leenPage).toHaveURL(new RegExp(refundCreated.document.shortId));

    // 6. Soft-delete Refund policy -> chip immediately renders as Deleted; Restore -> returns live!
    await leenPage.goto(runbookUrl);
    const refundTreeRow = leenPage.locator('[role="treeitem"]', { hasText: "Refund policy" });
    await refundTreeRow.click({ button: "right" });
    await leenPage.getByRole("menuitem", { name: "Delete" }).click();

    const deletedDocChip = leenPage.locator(
      `[data-slot="collab-mention-chip"][data-mention-kind="document"][data-mention-id="${refundDocId}"]`,
    );
    await expect(deletedDocChip).toHaveAttribute("data-deleted", "true");
    await expect(deletedDocChip).toContainText("Deleted");

    // Restore Refund policy via Trash -> chip immediately returns live and clickable!
    await leenPage.getByRole("button", { name: "Trash" }).click();
    await leenPage
      .getByRole("listitem")
      .filter({ hasText: "Refund policy" })
      .getByRole("button", { name: "Restore" })
      .click();
    await leenPage.getByRole("button", { name: "Trash" }).click();
    await expect(deletedDocChip).not.toHaveAttribute("data-deleted", "true");
    await expect(deletedDocChip.locator("button")).toBeVisible();

    // 7. Insert mentions of Checkout runbook inside Task description, Project brief, and Incident log!
    // 7a. Task description `/` full M1 block menu + mention
    await leenPage.goto(makeUrl({ task: "PAY-1" }));
    const taskDescEditor = leenPage.getByRole("textbox", { name: "Description" });
    await expect(taskDescEditor).toBeVisible();
    await taskDescEditor.click();
    await leenPage.keyboard.type("/");
    const taskSlashMenu = leenPage.getByRole("menu", { name: "Insert block" });
    await expect(taskSlashMenu).toBeVisible();
    await expect(taskSlashMenu.getByRole("menuitem", { name: /^Paragraph\b/ })).toBeVisible();
    await expect(taskSlashMenu.getByRole("menuitem", { name: /Heading 1/ })).toBeVisible();
    await expect(taskSlashMenu.getByRole("menuitem", { name: /Toggle/ })).toBeVisible();
    await expect(taskSlashMenu.getByRole("menuitem", { name: /Callout/ })).toBeVisible();
    await expect(taskSlashMenu.getByRole("menuitem", { name: /Divider/ })).toBeVisible();
    await expect(taskSlashMenu.getByRole("menuitem", { name: /Table/ })).toBeVisible();
    await leenPage.keyboard.press("Escape");
    await leenPage.keyboard.press("Backspace");

    await leenPage.keyboard.type("Steps are in @Checkout runbook");
    await expect(mentionMenu).toBeVisible();
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("Roll back first if pay stops.");
    await expect(
      taskDescEditor.locator(
        `[data-slot="collab-mention-chip"][data-mention-kind="document"][data-mention-id="${runbookDocId}"]`,
      ),
    ).toBeVisible();

    // Wait briefly so Task description settles cleanly before navigating away.
    await leenPage.waitForTimeout(2_600);

    // 7b. Project brief mention
    await leenPage.goto(makeUrl({ project: projectLinkReference(project) }));
    const briefRegion = leenPage.getByRole("region", { name: "Project brief" });
    await briefRegion.getByRole("button", { name: "Edit brief" }).click();
    const briefEditor = briefRegion.getByRole("textbox", { name: "Project brief editor" });
    await expect(briefEditor).toBeVisible();
    await briefEditor.click();
    await leenPage.keyboard.press("End");
    await leenPage.keyboard.type(" follow @Checkout runbook");
    await expect(mentionMenu).toBeVisible();
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("for every release.");
    await expect(
      briefEditor.locator(
        `[data-slot="collab-mention-chip"][data-mention-kind="document"][data-mention-id="${runbookDocId}"]`,
      ),
    ).toBeVisible();
    await leenPage.waitForTimeout(2_600);

    // 7c. Document (Incident log) mention
    await leenPage.goto(makeUrl({ document: documentLinkReference(incidentCreated.document) }));
    const incidentBody = leenPage.getByRole("textbox", { name: "Document body" });
    await expect(incidentBody).toBeVisible();
    await incidentBody.click();
    await leenPage.keyboard.type("Dec 9: rolled back with @Checkout runbook");
    await expect(mentionMenu).toBeVisible();
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("in 6 minutes.");
    await leenPage.waitForTimeout(2_600);

    // 8. Open Checkout runbook and verify Backlinks lists Task, Project, and Document!
    await leenPage.goto(runbookUrl);
    const backlinksSection = leenPage.locator('[data-slot="document-backlinks"]');
    await expect(backlinksSection).toBeVisible({ timeout: 12_000 });
    await expect(backlinksSection.locator('[data-slot="document-backlinks-count"]')).toHaveText(
      "3",
    );
    await expect(
      backlinksSection.locator('[data-slot="document-backlink-item"][data-source-type="task"]'),
    ).toContainText("PAY-1 Safari pay button v2");
    await expect(
      backlinksSection.locator('[data-slot="document-backlink-item"][data-source-type="project"]'),
    ).toContainText("Safari checkout");
    await expect(
      backlinksSection.locator('[data-slot="document-backlink-item"][data-source-type="document"]'),
    ).toContainText("Incident log");

    // Capture 2x light & dark `backlinks` design shots.
    await backlinksSection.scrollIntoViewIfNeeded();
    await captureDocumentDesign(leenPage, "backlinks");

    // 9. Soft-delete mentioning Document (Incident log) -> immediately hidden from Backlinks; Restore -> reappears!
    const incidentTreeRow = leenPage.locator('[role="treeitem"]', { hasText: "Incident log" });
    await incidentTreeRow.click({ button: "right" });
    await leenPage.getByRole("menuitem", { name: "Delete" }).click();

    await expect(backlinksSection.locator('[data-slot="document-backlinks-count"]')).toHaveText(
      "2",
    );
    await expect(
      backlinksSection.locator('[data-slot="document-backlink-item"][data-source-type="document"]'),
    ).toHaveCount(0);

    // Click Undo in the toast to restore Incident log -> immediately reappears in Backlinks!
    await leenPage.getByRole("button", { name: "Undo" }).click();
    await expect(backlinksSection.locator('[data-slot="document-backlinks-count"]')).toHaveText(
      "3",
    );
    await expect(
      backlinksSection.locator('[data-slot="document-backlink-item"][data-source-type="document"]'),
    ).toContainText("Incident log");

    // Click the Incident log backlink item -> navigates directly to Incident log!
    await backlinksSection
      .locator('[data-slot="document-backlink-item"][data-source-type="document"]')
      .click();
    await expect(leenPage).toHaveURL(new RegExp(incidentCreated.document.shortId));
  } finally {
    await Promise.allSettled(contexts.map((ctx) => ctx.close()));
    await site.dispose();
  }
});
