import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { pageUrl } from "./page-url.ts";
import { openTaskFilter, taskViewTab } from "./task-toolbar.ts";

// Workspace Tasks v1 — Web Task list & New Task (SIGO-653, Decision 0124):
// Drives the real built `sigo-server` (WorkspaceStore DO + D1) and built Web bundle via Playwright
// across multiple browser contexts (Owner, Member, Guest) and offline/online transitions.

const MOD = process.platform === "darwin" ? "Meta" : "Control";

async function openWorkspacePage(
  page: Page,
  localEnv: LocalEnvironment,
  service: Awaited<ReturnType<typeof startLocalService>>["service"],
  sessionToken: string,
  address: string,
) {
  await localEnv.signIn(page);
  await signInAs(page, service, sessionToken);
  await page.goto(pageUrl(localEnv.href, service, { kind: "tasks", address }), {
    waitUntil: "domcontentloaded",
  });
  await expect(page.getByRole("button", { name: "Payments, switch Workspace" })).toBeVisible({
    timeout: 15_000,
  });
}

const SHOT_DPR = process.env.SIGO_DESIGN_SHOTS ? 2 : 1;

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: SHOT_DPR,
});

test.describe("Workspace Tasks: list, New Task, shortcuts, offline, and real-time sync", () => {
  test.setTimeout(120_000);

  test("New Task (C, Cmd+Enter, Create more, draft/Discard), grouping/folding, filters, shortcuts, Undo/Cmd+Z, and Guest read-only", async ({
    browser,
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-workspace-tasks-main-");
    const core = await startCore(join(root, "core"), "workspace-tasks-main");
    let localEnv: LocalEnvironment | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    let guestContext: BrowserContext | undefined;

    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      const { service } = await startLocalService({ webOrigin: localEnv.origin });
      disposeService = () => service.dispose();
      const d1 = await service.d1();

      const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
      const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
      const guest = await createTestAccount(d1, { name: "Sam Guest", email: "sam@example.com" });

      const created = await service.fetch("/v1/workspaces", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Payments",
          key: "PAY",
          address: "payments",
          color: "tile-1",
        }),
      });
      expect(created.status).toBe(201);
      const workspace = (await created.json()) as { id: string; address: string };

      await addWorkspaceMember(d1, workspace.id, mei, { invitedBy: owner });
      await addWorkspaceMember(d1, workspace.id, guest, { role: "guest", via: "link" });

      await page.setViewportSize({ width: 1440, height: 900 });
      await openWorkspacePage(page, localEnv, service, owner.sessionToken, workspace.address);

      // Empty state matches DeskTaskList `empty`.
      await expect(page.getByRole("heading", { name: "What needs to be done?" })).toBeVisible();
      await recordDesignShot(page, {
        board: "DeskTaskList",
        state: { platform: "web", tab: "tasks", state: "empty" },
        theme: "light",
      });

      // Press `C` -> New Task opens with Title focused.
      await page.keyboard.press("c");
      const dialog = page.getByRole("dialog", { name: "New Task" });
      await expect(dialog).toBeVisible();
      const titleInput = dialog.getByRole("textbox", { name: "Title" });
      await expect(titleInput).toBeFocused();
      await recordDesignShot(page, {
        board: "DeskNewTask",
        state: { platform: "web", state: "blank" },
        theme: "light",
      });

      // Type draft, close dialog, reopen -> draft restored, then Discard clears it.
      await titleInput.fill("Fix Safari pay click");
      await dialog
        .getByRole("textbox", { name: "Description" })
        .fill("Checkout pay button fails on Safari 17.");
      await recordDesignShot(page, {
        board: "DeskNewTask",
        state: { platform: "web", state: "filled" },
        theme: "light",
      });
      await dialog.getByRole("button", { name: "Close" }).click();
      await expect(dialog).toBeHidden();

      await page.keyboard.press("c");
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText("Draft restored")).toBeVisible();
      await expect(titleInput).toHaveValue("Fix Safari pay click");
      await recordDesignShot(page, {
        board: "DeskNewTask",
        state: { platform: "web", state: "draft-restored" },
        theme: "light",
      });
      await dialog.getByRole("button", { name: "Discard" }).click();
      await expect(dialog.getByText("Draft restored")).toBeHidden();
      await expect(titleInput).toHaveValue("");

      // Toggle `Create more`, create multiple Tasks via Cmd+Enter across statuses/priorities/owners.
      await dialog.getByRole("switch", { name: "Create more" }).click();

      // Task 1: In progress, High, assigned to Leen (self)
      await titleInput.fill("Safari checkout fixes");
      await dialog.getByRole("button", { name: "Status: Todo" }).click();
      await page.getByRole("option", { name: "In progress" }).click();
      await dialog.getByRole("button", { name: "Priority: Priority" }).click();
      await page.getByRole("menuitem", { name: "High" }).click();
      await dialog.getByRole("button", { name: "Assignee: Unassigned" }).click();
      // Guest must NEVER appear in the Assignee picker.
      await expect(page.getByRole("option", { name: /Sam Guest/ })).toHaveCount(0);
      await page.getByRole("option", { name: "Assign to me", exact: true }).click();
      await titleInput.press(`${MOD}+Enter`);
      await expect(dialog.getByRole("status")).toContainText("Created Safari checkout fixes");
      await expect(titleInput).toHaveValue("");
      await expect(titleInput).toBeFocused();
      await recordDesignShot(page, {
        board: "DeskNewTask",
        state: { platform: "web", state: "create-more" },
        theme: "light",
      });

      // Task 2: Todo, Low, assigned to Mei
      await titleInput.fill("Remove legacy coupon table");
      await dialog.getByRole("button", { name: "Priority: Priority" }).click();
      await page.getByRole("menuitem", { name: "Low" }).click();
      await dialog.getByRole("button", { name: "Assignee: Unassigned" }).click();
      await page.getByRole("option", { name: "Assign to Mei" }).click();
      await titleInput.press(`${MOD}+Enter`);
      await expect(dialog.getByRole("status")).toContainText("Created Remove legacy coupon table");

      // Task 3: Todo, Urgent, assigned to Leen
      await titleInput.fill("Fix Safari pay click");
      await dialog.getByRole("button", { name: "Priority: Priority" }).click();
      await page.getByRole("menuitem", { name: "Urgent" }).click();
      await dialog.getByRole("button", { name: "Assignee: Unassigned" }).click();
      await page.getByRole("option", { name: "Assign to me", exact: true }).click();
      await titleInput.press(`${MOD}+Enter`);
      await expect(dialog.getByRole("status")).toContainText("Created Fix Safari pay click");

      // Task 4: Backlog
      await titleInput.fill("Saved cards for returning customers");
      await dialog.getByRole("button", { name: "Status: Todo" }).click();
      await page.getByRole("option", { name: "Backlog" }).click();
      await titleInput.press(`${MOD}+Enter`);

      // Task 5: Done (folded Completed status group)
      await titleInput.fill("Migrate receipts to PDF");
      await dialog.getByRole("button", { name: "Status: Todo" }).click();
      await page.getByRole("option", { name: "Done" }).click();
      await titleInput.press(`${MOD}+Enter`);

      // Task 6: Canceled (folded Canceled status group)
      await titleInput.fill("Legacy IE11 fallback");
      await dialog.getByRole("button", { name: "Status: Todo" }).click();
      await page.getByRole("option", { name: "Canceled" }).click();
      await titleInput.press(`${MOD}+Enter`);

      await dialog.getByRole("button", { name: "Close" }).click();
      await expect(dialog).toBeHidden();

      // Verify confirmed numbers (PAY-1 .. PAY-4 visible in open groups).
      await expect(page.getByText("PAY-1", { exact: true })).toBeVisible();
      await expect(page.getByText("PAY-3", { exact: true })).toBeVisible();

      // Verify status group order: Started -> Unstarted -> Backlog, one header per status.
      const groupStatuses = await page
        .locator('[data-slot="task-group-header"]')
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-status-id")));
      expect(groupStatuses).toEqual(["status_in_progress", "status_planned", "status_backlog"]);
      await expect(page.locator('[data-slot="task-group-header"]')).toHaveText([
        "In progress1",
        "Todo2",
        "Backlog1",
      ]);

      // Each closed status starts folded with its own count.
      const acceptedToggle = page.getByRole("button", { name: /Done\s*1/ });
      const canceledToggle = page.getByRole("button", { name: /Canceled\s*1/ });
      await expect(acceptedToggle).toHaveAttribute("aria-expanded", "false");
      await expect(canceledToggle).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByText("Migrate receipts to PDF")).toHaveCount(0);

      // Verify priority ordering inside Todo: Urgent (Fix Safari pay click) before Low (Remove legacy coupon table).
      const rowTitles = await page
        .locator('[data-slot="task-row"] a')
        .evaluateAll((nodes) => nodes.map((node) => node.textContent?.trim() ?? ""));
      expect(rowTitles.indexOf("Fix Safari pay click")).toBeLessThan(
        rowTitles.indexOf("Remove legacy coupon table"),
      );

      await recordDesignShot(page, {
        board: "DeskTaskList",
        state: { platform: "web", tab: "tasks", state: "all" },
        theme: "light",
      });

      // Expand Done folded row in place.
      await acceptedToggle.click();
      await expect(acceptedToggle).toHaveAttribute("aria-expanded", "true");
      await expect(page.getByText("Migrate receipts to PDF")).toBeVisible();
      await acceptedToggle.click();
      await expect(page.getByText("Migrate receipts to PDF")).toHaveCount(0);

      // Switch to My tasks -> Mei's task disappears, Leen's stay.
      await taskViewTab(page, "My tasks").click();
      await expect(page.getByText("Safari checkout fixes")).toBeVisible();
      await expect(page.getByText("Remove legacy coupon table")).toHaveCount(0);
      await recordDesignShot(page, {
        board: "DeskTaskList",
        state: { platform: "web", tab: "tasks", state: "mine" },
        theme: "light",
      });
      await taskViewTab(page, "All tasks").click();
      await expect(page.getByText("Remove legacy coupon table")).toBeVisible();

      // Filters: Priority -> Urgent.
      await openTaskFilter(page, "Priority");
      await page.getByRole("menuitem", { name: "Urgent" }).click();
      await page.keyboard.press("Escape");
      await expect(page.getByText("Fix Safari pay click")).toBeVisible();
      await expect(page.getByText("Safari checkout fixes")).toHaveCount(0);
      await page.getByRole("button", { name: "Clear the Priority filter" }).click();

      // Keyboard shortcuts on selected row: select PAY-1 (first row), press S -> Done -> Undo toast + Cmd+Z.
      await page.locator('[data-slot="task-row"]').first().hover();
      await page.keyboard.press("s");
      await page.getByRole("option", { name: "Done" }).click();
      const undoToast = page.locator('[data-slot="task-toast"]');
      await expect(undoToast).toContainText("PAY-1 moved to Done");
      await recordDesignShot(page, {
        board: "DeskTaskList",
        state: { platform: "web", tab: "tasks", state: "undo-toast" },
        theme: "light",
      });
      await page.keyboard.press(`${MOD}+z`);
      await expect(page.getByText("Safari checkout fixes")).toBeVisible();

      // Press P -> change priority, then click Undo button.
      await page.locator('[data-slot="task-row"]').first().hover();
      await page.keyboard.press("p");
      await page.getByRole("menuitem", { name: "Low" }).click();
      await expect(undoToast).toContainText("PAY-1 priority set to Low");
      await undoToast.getByRole("button", { name: /Undo/ }).click();
      await expect(undoToast).toBeHidden();

      // Press A -> Assignee picker excludes Guest; assign Mei then undo.
      await page.locator('[data-slot="task-row"]').first().hover();
      await page.keyboard.press("a");
      await expect(page.getByRole("option", { name: /Sam Guest/ })).toHaveCount(0);
      await page.getByRole("option", { name: "Assign to Mei" }).click();
      await expect(undoToast).toContainText("PAY-1 assigned to Mei");
      await page.keyboard.press(`${MOD}+z`);

      // Press Shift+D -> Due date picker opens -> choose Today.
      await page.locator('[data-slot="task-row"]').first().hover();
      await page.keyboard.press("Shift+D");
      await page.getByRole("button", { name: "Today", exact: true }).click();
      await expect(undoToast).toContainText("PAY-1 due");

      // Delete Task via Meta+Backspace -> disappears + Undo toast -> Cmd+Z restores.
      await page.locator('[data-slot="task-row"]').first().hover();
      await page.keyboard.press(`${MOD}+Backspace`);
      await expect(undoToast).toContainText("PAY-1 deleted");
      await expect(page.getByText("Safari checkout fixes")).toHaveCount(0);
      await page.keyboard.press(`${MOD}+z`);
      await expect(page.getByText("Safari checkout fixes")).toBeVisible();

      // Guest browser context: read-only, no New Task, no Invite, no My tasks, no pickers, shortcuts inactive.
      guestContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: SHOT_DPR,
      });
      const guestPage = await guestContext.newPage();
      await openWorkspacePage(guestPage, localEnv, service, guest.sessionToken, workspace.address);
      await expect(guestPage.getByText("Fix Safari pay click")).toBeVisible();
      await expect(guestPage.getByRole("button", { name: "New Task" })).toHaveCount(0);
      await expect(guestPage.getByRole("button", { name: "Invite" })).toHaveCount(0);
      await expect(taskViewTab(guestPage, "My tasks")).toHaveCount(0);
      await expect(guestPage.locator('[data-slot="task-row"] button')).toHaveCount(0);
      await guestPage.keyboard.press("c");
      await expect(guestPage.getByRole("dialog", { name: "New Task" })).toHaveCount(0);
      await recordDesignShot(guestPage, {
        board: "DeskTaskList",
        state: { platform: "web", tab: "tasks", state: "guest" },
        theme: "light",
      });
      await recordDesignShot(guestPage.locator('[data-slot="workspace-top-bar"]'), {
        board: "DeskWorkspaceBar",
        state: {
          platform: "web",
          tab: "tasks",
          menu: "closed",
          workspace: "payments",
          primary: "false",
          offline: "false",
          guest: "true",
        },
        theme: "light",
      });
    } finally {
      await guestContext?.close();
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("two browser contexts sync within 1s, work offline with pending indicator, and revert rejected edits with a toast", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sigo-workspace-tasks-sync-");
    const core = await startCore(join(root, "core"), "workspace-tasks-sync");
    let localEnv: LocalEnvironment | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    let ownerContext: BrowserContext | undefined;
    let memberContext: BrowserContext | undefined;

    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      const { service } = await startLocalService({ webOrigin: localEnv.origin });
      disposeService = () => service.dispose();
      const d1 = await service.d1();

      const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
      const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });

      const created = await service.fetch("/v1/workspaces", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Payments",
          key: "PAY",
          address: "payments",
          color: "tile-1",
        }),
      });
      expect(created.status).toBe(201);
      const workspace = (await created.json()) as { id: string; address: string };
      await addWorkspaceMember(d1, workspace.id, mei, { invitedBy: owner });

      ownerContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: SHOT_DPR,
      });
      memberContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: SHOT_DPR,
      });
      const ownerPage = await ownerContext.newPage();
      const memberPage = await memberContext.newPage();

      await openWorkspacePage(ownerPage, localEnv, service, owner.sessionToken, workspace.address);
      await openWorkspacePage(memberPage, localEnv, service, mei.sessionToken, workspace.address);
      await expect(
        ownerPage.getByRole("heading", { name: "What needs to be done?" }),
      ).toBeVisible();
      await expect(
        memberPage.getByRole("heading", { name: "What needs to be done?" }),
      ).toBeVisible();

      // 1. Real-time sync <= 1s: Owner creates a Task, Member sees it within 1000ms.
      await ownerPage.keyboard.press("c");
      const ownerDialog = ownerPage.getByRole("dialog", { name: "New Task" });
      await ownerDialog.getByRole("textbox", { name: "Title" }).fill("Real-time synced task");
      const createStartedAt = Date.now();
      await ownerDialog.getByRole("textbox", { name: "Title" }).press(`${MOD}+Enter`);

      await expect(memberPage.getByText("Real-time synced task")).toBeVisible({ timeout: 1_000 });
      const createSyncMs = Date.now() - createStartedAt;
      expect(createSyncMs).toBeLessThanOrEqual(1_000);
      await expect(memberPage.getByText("PAY-1", { exact: true })).toBeVisible({ timeout: 2_000 });

      // Owner updates status to In progress -> Member sees it under In progress within 1000ms.
      await ownerPage.locator('[data-slot="task-row"]').first().hover();
      await ownerPage.keyboard.press("s");
      const updateStartedAt = Date.now();
      await ownerPage.getByRole("option", { name: "In progress" }).click();
      await expect(
        memberPage.locator('[data-slot="task-group-header"][data-status-id="status_in_progress"]'),
      ).toBeVisible({ timeout: 1_000 });
      const updateSyncMs = Date.now() - updateStartedAt;
      expect(updateSyncMs).toBeLessThanOrEqual(1_000);

      // 2. Offline mode: Member goes offline, creates a Task + edits PAY-1, sees PAY-... and Offline · N changes pending.
      await memberContext.setOffline(true);
      await expect(memberPage.locator('[data-slot="workspace-offline-status"]')).toBeVisible();

      await memberPage.keyboard.press("c");
      const memberDialog = memberPage.getByRole("dialog", { name: "New Task" });
      await memberDialog.getByRole("textbox", { name: "Title" }).fill("Offline created task");
      await memberDialog.getByRole("textbox", { name: "Title" }).press(`${MOD}+Enter`);

      // Immediately visible with muted pending identifier `PAY-...` and pending counter.
      await expect(memberPage.getByText("Offline created task")).toBeVisible();
      await expect(memberPage.getByLabel("Number pending", { exact: true })).toHaveText(
        "PAY-\u2026",
      );
      await expect(memberPage.locator('[data-slot="workspace-offline-status"]')).toContainText(
        "Offline \u00B7 1 change pending",
      );

      await recordDesignShot(memberPage, {
        board: "DeskTaskList",
        state: { platform: "web", tab: "tasks", state: "pending-number" },
        theme: "light",
      });
      await recordDesignShot(memberPage, {
        board: "DeskTaskList",
        state: { platform: "web", tab: "tasks", state: "offline-pending" },
        theme: "light",
      });
      await recordDesignShot(memberPage.locator('[data-slot="workspace-top-bar"]'), {
        board: "DeskWorkspaceBar",
        state: {
          platform: "web",
          tab: "tasks",
          menu: "closed",
          workspace: "payments",
          primary: "true",
          offline: "true",
          guest: "false",
        },
        theme: "light",
      });

      // While Member is offline, Member edits PAY-1 priority (queued as 2nd change) and Owner deletes PAY-1 online!
      const pay1RowOnMember = memberPage
        .locator('[data-slot="task-row"]')
        .filter({ hasText: "Real-time synced task" });
      await pay1RowOnMember.hover();
      await memberPage.keyboard.press("p");
      await memberPage.getByRole("menuitem", { name: "Urgent" }).click();
      await expect(memberPage.locator('[data-slot="workspace-offline-status"]')).toContainText(
        "Offline \u00B7 2 changes pending",
      );

      // Owner deletes PAY-1 online and wait for WorkspaceStore to confirm deletion before Member reconnects.
      await ownerPage.locator('[data-slot="task-row"]').first().hover();
      await ownerPage.keyboard.press(`${MOD}+Backspace`);
      await expect(ownerPage.getByText("Real-time synced task")).toHaveCount(0);
      await expect
        .poll(async () => {
          const res = await service.fetch(
            `/v1/workspaces/tasks/resolve?identifier=PAY-1&workspaceId=${encodeURIComponent(workspace.id)}`,
            { headers: { Authorization: `Bearer ${owner.sessionToken}` } },
          );
          if (!res.ok) return null;
          const body = (await res.json()) as { status?: string };
          return body.status ?? null;
        })
        .toBe("deleted");

      // 3. Member reconnects -> Offline task syncs & gets real number PAY-2; stale edit on deleted PAY-1 is rejected with toast!
      await memberContext.setOffline(false);

      // Rejection toast explains why without any modal dialog.
      await expect(memberPage.locator('[data-slot="task-toast"]')).toContainText(
        "PAY-1 was deleted by Leen",
        { timeout: 10_000 },
      );
      await expect(memberPage.getByRole("alertdialog")).toHaveCount(0);
      await expect(memberPage.getByText("Real-time synced task")).toHaveCount(0);

      // Offline-created Task receives real number PAY-2 and appears on Owner's screen too!
      await expect(memberPage.getByText("PAY-2", { exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(memberPage.locator('[data-slot="workspace-offline-status"]')).toHaveCount(0);
      await expect(ownerPage.getByText("Offline created task")).toBeVisible({ timeout: 5_000 });
      await expect(ownerPage.getByText("PAY-2", { exact: true })).toBeVisible({ timeout: 5_000 });
    } finally {
      await ownerContext?.close();
      await memberContext?.close();
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
