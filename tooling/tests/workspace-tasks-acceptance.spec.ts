import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { requirePerfLane } from "./perf-lane.ts";
import { openTaskFilter, taskViewTab } from "./task-toolbar.ts";
import {
  inspectWorkspaceStorageInPage,
  measureStoredReplica,
} from "./workspace-task-acceptance-storage.ts";

// Multi-user Workspaces and 10,000-Task budgets on Miniflare and Chromium (SIGO-656, ADR-0059, ADR-0060, Decision 0124).

const payments = { name: "Payments", address: "payments", color: "tile-1" };
const MOD = process.platform === "darwin" ? "Meta" : "Control";
const OPEN_PALETTE = process.platform === "darwin" ? "Meta+k" : "Control+Shift+K";
// The two named benchmark labels are assignable. Their merged alias is not.
const EXTRA_PERFORMANCE_LABELS = 498;
const PERFORMANCE_COMMENTS = 50_000;
/** Tasks that the person has not read. A tenth of them mention them. */
const PERFORMANCE_UPDATES = 1_000;
const SHOT_DPR = process.env.SIGO_DESIGN_SHOTS ? 2 : 1;

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: SHOT_DPR,
});

async function openWorkspaceUrl(
  page: Page,
  localEnv: LocalEnvironment,
  service: Awaited<ReturnType<typeof startLocalService>>["service"],
  sessionToken: string,
  workspaceId: string,
  taskKey?: string,
) {
  await localEnv.signIn(page);
  await signInAs(page, service, sessionToken);
  const url = new URL(localEnv.href);
  url.searchParams.set("service", service.origin.origin);
  url.searchParams.set("workspaces", workspaceId);
  if (taskKey) url.searchParams.set("task", taskKey);
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
}

test.describe("Workspace Tasks v1 acceptance & 10,000-Task performance budgets (SIGO-656)", () => {
  test.setTimeout(180_000);

  test("verifies multi-user real-time sync (<= 1s), offline reconnect with zero duplicates, collab carets & offline merge, delete/restore, former key rewrite, Guest demotion rollback, and member removal replica + Yjs wipe", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sigo-workspace-tasks-accept-");
    const core = await startCore(join(root, "core"), "workspace-tasks-accept");
    let localEnv: LocalEnvironment | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    let ownerContext: BrowserContext | undefined;
    let memberContext: BrowserContext | undefined;

    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      const { service } = await startLocalService({ webOrigin: localEnv.origin });
      disposeService = () => service.dispose();
      const d1 = await service.d1();

      const owner = await createTestAccount(d1, { name: "Leen", email: "leen-acc@example.com" });
      const mei = await createTestAccount(d1, { name: "Mei", email: "mei-acc@example.com" });

      const created = await service.fetch("/v1/workspaces", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ...payments, key: "OLD" }),
      });
      expect(created.status).toBe(201);
      const workspace = (await created.json()) as { id: string; version: number };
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

      await openWorkspaceUrl(ownerPage, localEnv, service, owner.sessionToken, workspace.id);
      await openWorkspaceUrl(memberPage, localEnv, service, mei.sessionToken, workspace.id);
      await expect(ownerPage.getByRole("heading", { name: "What needs to be done?" })).toBeVisible({
        timeout: 15_000,
      });
      await expect(memberPage.getByRole("heading", { name: "What needs to be done?" })).toBeVisible(
        { timeout: 15_000 },
      );

      // 1. Two members real-time sync (online remote edit visible <= 1 s).
      await ownerPage.keyboard.press("c");
      const ownerDialog = ownerPage.getByRole("dialog", { name: "New Task" });
      await ownerDialog.getByRole("textbox", { name: "Title" }).fill("Acceptance primary task");
      const createStartedAt = Date.now();
      await ownerDialog.getByRole("textbox", { name: "Title" }).press(`${MOD}+Enter`);
      await expect(memberPage.getByText("Acceptance primary task")).toBeVisible({ timeout: 1_000 });
      const createSyncMs = Date.now() - createStartedAt;
      expect(createSyncMs).toBeLessThanOrEqual(1_000);
      await expect(memberPage.getByText("OLD-1", { exact: true })).toBeVisible({ timeout: 2_000 });

      // 2. Offline edit -> reconnect -> auto-syncs with zero duplicates.
      await memberContext.setOffline(true);
      await expect(memberPage.locator('[data-slot="workspace-offline-status"]')).toBeVisible();
      await memberPage.keyboard.press("c");
      const memberDialog = memberPage.getByRole("dialog", { name: "New Task" });
      await memberDialog.getByRole("textbox", { name: "Title" }).fill("Offline synced zero-dupe");
      await memberDialog.getByRole("textbox", { name: "Title" }).press(`${MOD}+Enter`);
      await expect(memberPage.getByLabel("Number pending", { exact: true })).toHaveText(
        "OLD-\u2026",
      );
      await expect(memberPage.locator('[data-slot="workspace-offline-status"]')).toContainText(
        "Offline \u00B7 1 change pending",
      );

      await memberContext.setOffline(false);
      await expect(memberPage.getByText("OLD-2", { exact: true })).toBeVisible({ timeout: 10_000 });
      await expect(memberPage.locator('[data-slot="workspace-offline-status"]')).toHaveCount(0);
      await expect(ownerPage.getByText("Offline synced zero-dupe")).toBeVisible({ timeout: 5_000 });
      await expect(
        ownerPage.locator('[data-slot="task-row"]', { hasText: "Offline synced zero-dupe" }),
      ).toHaveCount(1);
      await expect(
        memberPage.locator('[data-slot="task-row"]', { hasText: "Offline synced zero-dupe" }),
      ).toHaveCount(1);

      // 3. Description collaborative carets + offline concurrent merge (zero conflict prompt).
      await ownerPage.getByRole("link", { name: /Acceptance primary task/ }).click();
      const ownerEditor = ownerPage.getByRole("textbox", { name: "Description" });
      await expect(ownerEditor).toBeVisible({ timeout: 15_000 });

      await memberPage.getByRole("link", { name: /Acceptance primary task/ }).click();
      const memberEditor = memberPage.getByRole("textbox", { name: "Description" });
      await expect(memberEditor).toBeVisible({ timeout: 15_000 });

      await ownerEditor.click();
      await ownerPage.keyboard.type("Shared description start.");
      await expect(memberEditor).toContainText("Shared description start.", { timeout: 10_000 });

      await memberEditor.click();
      await memberPage.keyboard.press("Enter");
      await memberPage.keyboard.type("Mei live caret check.");
      await expect(ownerEditor).toContainText("Mei live caret check.", { timeout: 10_000 });
      await expect(ownerPage.getByRole("img", { name: "Mei is editing here" })).toBeVisible({
        timeout: 10_000,
      });

      // Concurrent offline edits merge cleanly on reconnect with zero conflict dialogs.
      // Both write after the last word. At the start of a line that begins with the same letters, what two people
      // insert at one place is merged letter by letter, and a press in the middle of the text can land there.
      await memberContext.setOffline(true);
      await memberEditor.getByText("Mei live caret check.").click();
      await memberPage.keyboard.press("End");
      await memberPage.keyboard.press("Enter");
      await memberPage.keyboard.type("OfflineMeiMergeToken");
      await expect(memberEditor).toContainText("OfflineMeiMergeToken");

      await ownerEditor.getByText("Mei live caret check.").click();
      await ownerPage.keyboard.press("End");
      await ownerPage.keyboard.press("Enter");
      await ownerPage.keyboard.type("OnlineLeenMergeToken");
      await expect(ownerEditor).toContainText("OnlineLeenMergeToken");

      await memberContext.setOffline(false);
      await expect(ownerEditor).toContainText("OfflineMeiMergeToken", { timeout: 15_000 });
      await expect(memberEditor).toContainText("OnlineLeenMergeToken", { timeout: 15_000 });
      await expect(ownerPage.getByRole("dialog")).toHaveCount(0);
      await expect(memberPage.getByRole("dialog")).toHaveCount(0);

      // Return both contexts to the Task list.
      await ownerPage.getByRole("button", { name: "Payments", exact: true }).click();
      await memberPage.getByRole("button", { name: "Payments", exact: true }).click();
      await expect(ownerPage.getByText("Acceptance primary task")).toBeVisible();
      await expect(memberPage.getByText("Acceptance primary task")).toBeVisible();

      // 4. Delete & restore preserving the exact same number (OLD-1).
      const old1Row = ownerPage
        .locator('[data-slot="task-row"]')
        .filter({ hasText: "Acceptance primary task" });
      await old1Row.hover();
      await expect(old1Row).toHaveAttribute("data-selected", "true");
      await ownerPage.keyboard.press(`${MOD}+Backspace`);
      await expect(ownerPage.locator('[data-slot="task-toast"]')).toContainText("OLD-1 deleted");
      await expect(
        ownerPage.locator('[data-slot="task-row"]', { hasText: "Acceptance primary task" }),
      ).toHaveCount(0);

      await expect
        .poll(async () => {
          const res = await service.fetch(
            `/v1/workspaces/tasks/resolve?identifier=OLD-1&workspaceId=${encodeURIComponent(workspace.id)}`,
            { headers: { Authorization: `Bearer ${owner.sessionToken}` } },
          );
          if (!res.ok) return null;
          const body = (await res.json()) as { status?: string };
          return body.status ?? null;
        })
        .toBe("deleted");

      await openWorkspaceUrl(
        ownerPage,
        localEnv,
        service,
        owner.sessionToken,
        workspace.id,
        "OLD-1",
      );
      await expect(
        ownerPage.getByRole("heading", { level: 1, name: "OLD-1 was deleted" }),
      ).toBeVisible({ timeout: 15_000 });
      await ownerPage.getByRole("button", { name: "Restore" }).click();
      await expect(
        ownerPage.getByRole("heading", { level: 1, name: "Acceptance primary task" }),
      ).toBeVisible({ timeout: 15_000 });
      await expect(ownerPage.getByRole("navigation", { name: "Breadcrumb" })).toContainText(
        "OLD-1",
      );

      // 5. Former Workspace key (`OLD-1`) resolves & rewrites URL canonically to `PAY-1`.
      const renameRes = await service.fetch(`/v1/workspaces/${workspace.id}`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ key: "PAY", version: workspace.version }),
      });
      expect(renameRes.status).toBe(200);

      await openWorkspaceUrl(
        ownerPage,
        localEnv,
        service,
        owner.sessionToken,
        workspace.id,
        "OLD-1",
      );
      await expect(
        ownerPage.getByRole("heading", { level: 1, name: "Acceptance primary task" }),
      ).toBeVisible({ timeout: 15_000 });
      await expect(ownerPage).toHaveURL(/task=PAY-1/);

      const ownerClient = createWorkspaceHttpClient({
        serviceOrigin: service.origin.origin,
        workspaceId: workspace.id,
        getToken: () => owner.sessionToken,
      });
      await ownerClient.mutate({
        type: "taskLabels.create",
        mutationId: crypto.randomUUID(),
        payload: { id: "acceptance-revoke", name: "Review access" },
      });

      const memberTaskRow = memberPage
        .locator('[data-slot="task-row"]')
        .filter({ hasText: "Offline synced zero-dupe" });
      const memberTask = memberTaskRow.getByRole("link", { name: /Offline synced zero-dupe/ });
      const offlineBadge = memberPage.locator('[data-slot="workspace-offline-status"]');
      const labelPicker = memberPage.getByRole("dialog", { name: "Labels", exact: true });
      const labelOption = labelPicker.getByRole("option", { name: "Review access", exact: true });
      const labelChip = memberTaskRow.getByRole("button", { name: "Review access", exact: true });
      async function queueLabelWhileOffline() {
        await memberTask.focus();
        await memberPage.keyboard.press("l");
        await expect(labelOption).toBeVisible();
        await memberPage.context().setOffline(true);
        await expect(offlineBadge).toBeVisible();
        await labelOption.click();
        await labelPicker.getByRole("combobox").press("Escape");
        await expect(labelChip).toBeVisible();
      }

      // 6. Member demoted to Guest while offline -> unsynced mutation rejected & rolled back with toast + UI switches immediately to read-only!
      await queueLabelWhileOffline();
      await memberTaskRow.hover();
      await memberPage.keyboard.press("p");
      await memberPage.getByRole("menuitem", { name: "Urgent" }).click();
      await expect(memberPage.locator('[data-slot="workspace-offline-status"]')).toContainText(
        "Offline \u00B7 2 changes pending",
      );

      // Owner demotes Mei from Member -> Guest on the server.
      const demoteRes = await service.fetch(
        `/v1/workspaces/${workspace.id}/members/${mei.accountId}/role`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${owner.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ role: "guest" }),
        },
      );
      expect(demoteRes.status).toBe(200);

      // Mei reconnects -> queued mutation is rejected & rolled back with non-blocking toast, UI switches immediately to read-only!
      await memberContext.setOffline(false);
      await expect(memberPage.locator('[data-slot="task-toast"]')).toContainText(
        "Guests can view Tasks but cannot edit them.",
        { timeout: 10_000 },
      );
      await expect(memberPage.getByRole("alertdialog")).toHaveCount(0);
      await expect(memberPage.getByRole("button", { name: "New Task" })).toHaveCount(0);
      await expect(memberPage.getByRole("button", { name: "Invite" })).toHaveCount(0);
      await expect(taskViewTab(memberPage, "My tasks")).toHaveCount(0);
      await expect(memberPage.locator('[data-slot="task-row"] button')).toHaveCount(0);
      await expect(memberTaskRow.getByLabel("Priority: Urgent")).toHaveCount(0);
      await expect(memberTaskRow.getByText("Review access", { exact: true })).toHaveCount(0);

      const promoteRes = await service.fetch(
        `/v1/workspaces/${workspace.id}/members/${mei.accountId}/role`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${owner.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ role: "member" }),
        },
      );
      expect(promoteRes.status).toBe(200);
      await expect(memberPage.getByRole("button", { name: "New Task" })).toBeVisible();
      await queueLabelWhileOffline();
      await expect(offlineBadge).toContainText("1 change pending");

      // 7. Member removed -> access fails immediately, WS closes, AND local IndexedDB replica + Yjs storage are deleted!
      const storageBeforeRemoval = await inspectWorkspaceStorageInPage(memberPage, workspace.id);
      expect(storageBeforeRemoval.hasSyncDb).toBe(true);
      expect(storageBeforeRemoval.collabDocCount).toBeGreaterThanOrEqual(1);

      const removeRes = await service.fetch(
        `/v1/workspaces/${workspace.id}/members/${mei.accountId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${owner.sessionToken}` },
        },
      );
      expect(removeRes.status).toBe(200);

      await memberContext.setOffline(false);
      // UI switches to the removed no-access screen without reload.
      await expect(memberPage.getByRole("button", { name: "Go to Workspaces" })).toBeVisible({
        timeout: 10_000,
      });

      // Local IndexedDB replica AND Yjs storage (`sigo-collab-docs`) are wiped!
      await expect
        .poll(() => inspectWorkspaceStorageInPage(memberPage, workspace.id), { timeout: 10_000 })
        .toEqual({
          hasSyncDb: false,
          syncDbNames: [],
          collabDocCount: 0,
        });

      await expect(
        ownerPage
          .locator('[data-slot="task-row"]', { hasText: "Offline synced zero-dupe" })
          .getByText("Review access", { exact: true }),
      ).toHaveCount(0);

      // Server access fails immediately with 404 (no existence leak).
      const postRemovalApi = await service.fetch(`/v1/workspaces/${workspace.id}`, {
        headers: { Authorization: `Bearer ${mei.sessionToken}` },
      });
      expect(postRemovalApi.status).toBe(404);
    } finally {
      await ownerContext?.close();
      await memberContext?.close();
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("meets all 4 Decision 0124 performance budgets with 10,000 nested and top-level Tasks, 50,000 comments and 500 labels in Chromium (first load <= 2s + progress, cached first paint <= 100ms + zero skeleton, filter/group/search <= 50ms, remote edit <= 1s)", async ({
    browser,
  }) => {
    requirePerfLane(true);
    const root = mkdtempSync("/tmp/sigo-workspace-tasks-10k-");
    const core = await startCore(join(root, "core"), "workspace-tasks-10k");
    let localEnv: LocalEnvironment | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    let ownerContext: BrowserContext | undefined;
    let memberContext: BrowserContext | undefined;

    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      const { service } = await startLocalService({
        webOrigin: localEnv.origin,
        bulkTasksHost: true,
      });
      disposeService = () => service.dispose();
      const d1 = await service.d1();

      const owner = await createTestAccount(d1, { name: "Leen", email: "leen-10k@example.com" });
      const mei = await createTestAccount(d1, { name: "Mei", email: "mei-10k@example.com" });

      const created = await service.fetch("/v1/workspaces", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ...payments, key: "PAY" }),
      });
      expect(created.status).toBe(201);
      const workspace = (await created.json()) as { id: string };
      await addWorkspaceMember(d1, workspace.id, mei, { invitedBy: owner });

      // Seed 10,000 real Tasks directly into WorkspaceStore SQLite.
      const seedRes = await service.fetch("/__test/seed-tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: workspace.id,
          count: 10_000,
          ownerAccountIds: [owner.accountId, mei.accountId],
          nested: true,
          labels: true,
          extraLabels: EXTRA_PERFORMANCE_LABELS,
          comments: PERFORMANCE_COMMENTS,
          updates: PERFORMANCE_UPDATES,
        }),
      });
      expect(seedRes.status).toBe(200);
      const seeded = (await seedRes.json()) as { seeded: number; seq: number };
      expect(seeded.seeded).toBe(10_000);

      ownerContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: SHOT_DPR,
      });
      const ownerPage = await ownerContext.newPage();

      // Instrument DOM mutations BEFORE first load to capture exact progress bar visibility and first-load timing.
      await ownerPage.addInitScript(() => {
        const state = {
          progressSeen: false,
          progressCopies: [] as string[],
          skeletonSeen: false,
          workspaceMountedAt: 0,
          firstTaskRowPaintedAt: 0,
        };
        Object.defineProperty(window, "__sigoPerfProbe", {
          value: state,
          configurable: true,
        });

        const check = () => {
          const now = performance.now();
          if (
            state.workspaceMountedAt === 0 &&
            document.querySelector('[data-slot="workspaces-view"]')
          ) {
            state.workspaceMountedAt = now;
          }
          const progressSection = document.querySelector('[aria-label="Getting Tasks ready"]');
          if (progressSection) {
            state.progressSeen = true;
            const text = progressSection.textContent ?? "";
            if (text && !state.progressCopies.includes(text)) {
              state.progressCopies.push(text);
            }
          }
          const wsView = document.querySelector('[data-slot="workspaces-view"]');
          if (
            wsView &&
            (wsView.querySelector('[aria-label="Loading Workspaces"]') ||
              wsView.querySelector('[aria-label="Getting Tasks ready"]') ||
              wsView.querySelector('[data-slot="skeleton"]'))
          ) {
            state.skeletonSeen = true;
          }
          if (
            state.firstTaskRowPaintedAt === 0 &&
            document.querySelector('[data-slot="task-row"]')
          ) {
            state.firstTaskRowPaintedAt = now;
          }
        };

        const startObserver = () => {
          check();
          const observer = new MutationObserver(check);
          observer.observe(document.documentElement, {
            childList: true,
            subtree: true,
            characterData: true,
          });
        };

        if (document.readyState === "loading") {
          document.addEventListener("DOMContentLoaded", startObserver, { once: true });
        } else {
          startObserver();
        }
      });

      // 1. BUDGET 1: First load of 10,000 Tasks <= 2,000 ms AND displays progress!
      await localEnv.signIn(ownerPage);
      await signInAs(ownerPage, service, owner.sessionToken);
      const workspaceUrl = new URL(localEnv.href);
      workspaceUrl.searchParams.set("service", service.origin.origin);
      workspaceUrl.searchParams.set("workspaces", workspace.id);

      const firstLoadNavStart = Date.now();
      await ownerPage.goto(workspaceUrl.href, { waitUntil: "domcontentloaded" });
      await expect(ownerPage.locator('[data-slot="task-row"]').first()).toBeVisible({
        timeout: 10_000,
      });
      const firstLoadWallMs = Date.now() - firstLoadNavStart;

      // Verify all 10,000 Tasks arrived (3,000 Started + 2,000 Unstarted + 2,000 Backlog = 7,000 open;
      // plus 2,000 Done + 1,000 Canceled folded at bottom of the virtualized list).
      await expect(
        ownerPage.getByText("7,000 open").or(ownerPage.getByText("7000 open")),
      ).toBeVisible();
      // Scroll virtualized list to bottom to confirm folded Done (2000) & Canceled (1000) groups.
      await ownerPage.locator('section[aria-label="Task groups"]').evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await expect(ownerPage.getByRole("button", { name: /Done\s*2000/ })).toBeVisible();
      await expect(ownerPage.getByRole("button", { name: /Canceled\s*1000/ })).toBeVisible();
      await ownerPage.locator('section[aria-label="Task groups"]').evaluate((el) => {
        el.scrollTop = 0;
      });

      const firstLoadProbe = await ownerPage.evaluate(
        () =>
          (
            window as unknown as {
              __sigoPerfProbe: {
                progressSeen: boolean;
                progressCopies: string[];
                workspaceMountedAt: number;
                firstTaskRowPaintedAt: number;
              };
            }
          ).__sigoPerfProbe,
      );
      const firstLoadRenderMs = Math.round(
        firstLoadProbe.firstTaskRowPaintedAt - firstLoadProbe.workspaceMountedAt,
      );
      expect(firstLoadProbe.progressSeen).toBe(true);
      expect(
        firstLoadProbe.progressCopies.some((copy) =>
          copy.includes("Getting Payments ready on this device"),
        ),
      ).toBe(true);
      expect.soft(firstLoadRenderMs, "first replica mounts within 2 s").toBeLessThanOrEqual(2_000);
      expect(firstLoadWallMs).toBeLessThanOrEqual(2_500);

      // The progress counts what the list waits for, not the comments that follow it.
      expect(firstLoadProbe.progressCopies.join(" ")).not.toMatch(/of [5-9]\d,\d{3} Tasks/);

      // The comments arrive behind the list. The cached open below reads them too.
      const { syncDbNames } = await inspectWorkspaceStorageInPage(ownerPage, workspace.id);
      const replica = await measureStoredReplica(ownerPage, syncDbNames[0] ?? "");
      expect(replica.comments).toBe(PERFORMANCE_COMMENTS);
      const allStoredMs = Math.round(replica.storedAt - firstLoadProbe.workspaceMountedAt);

      // 2. BUDGET 2: Cached Task list first paint <= 100 ms with ZERO skeleton!
      // Reload the cached page and measure exact in-page time from WorkspacesView mount to first visible task-row!
      await ownerPage.reload({ waitUntil: "domcontentloaded" });
      await expect(ownerPage.locator('[data-slot="task-row"]').first()).toBeVisible({
        timeout: 5_000,
      });

      const cachedReloadProbe = await ownerPage.evaluate(
        () =>
          (
            window as unknown as {
              __sigoPerfProbe: {
                skeletonSeen: boolean;
                workspaceMountedAt: number;
                firstTaskRowPaintedAt: number;
              };
            }
          ).__sigoPerfProbe,
      );
      const cachedFirstPaintMs = Math.round(
        cachedReloadProbe.firstTaskRowPaintedAt - cachedReloadProbe.workspaceMountedAt,
      );
      expect(cachedReloadProbe.skeletonSeen).toBe(false);
      expect.soft(cachedFirstPaintMs, "cached list paints within 100 ms").toBeLessThanOrEqual(100);

      // 3. BUDGET 3: Local filter, group, and search over 10,000 Tasks <= 50 ms!
      // 3a. Filter (Priority -> Urgent)
      await openTaskFilter(ownerPage, "Priority");
      const urgentItem = ownerPage.getByRole("menuitem", { name: "Urgent" });
      await expect(urgentItem).toBeVisible();
      const filterMs = await ownerPage.evaluate(async () => {
        const items = [...document.querySelectorAll('[role="menuitem"]')];
        const target = items.find((el) => el.textContent?.trim() === "Urgent") as
          | HTMLElement
          | undefined;
        if (!target) throw new Error("Missing Urgent menuitem");
        const start = performance.now();
        target.click();
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        return performance.now() - start;
      });
      await ownerPage.keyboard.press("Escape");
      // 2,000 urgent tasks (indices % 5 === 0 -> status_in_progress + status_backlog = 2,000 open).
      await expect(
        ownerPage.getByText("2000 open").or(ownerPage.getByText("2,000 open")),
      ).toBeVisible();
      await ownerPage.getByRole("button", { name: "Clear the Priority filter" }).click();
      await expect(
        ownerPage.getByText("7000 open").or(ownerPage.getByText("7,000 open")),
      ).toBeVisible();
      expect.soft(filterMs, "local filter renders within 50 ms").toBeLessThanOrEqual(50);

      await openTaskFilter(ownerPage, "Labels");
      const checkoutOption = ownerPage.getByRole("option", { name: "Checkout, 1000 open Tasks" });
      await expect(checkoutOption).toBeVisible();
      const labelFilterMs = await checkoutOption.evaluate(async (option) => {
        const start = performance.now();
        if (!(option instanceof HTMLButtonElement)) throw new Error("Missing Checkout option");
        option.click();
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        return performance.now() - start;
      });
      await ownerPage.keyboard.press("Escape");
      await expect(ownerPage.getByRole("button", { name: "Labels any of Checkout" })).toBeVisible();
      await expect(ownerPage.getByText("1000 open", { exact: true })).toBeVisible();
      await expect(
        ownerPage.getByText("Benchmark payment workflow task #9991", { exact: true }),
      ).toBeVisible();
      await expect(
        ownerPage.getByText("Benchmark payment workflow task #9996", { exact: true }),
      ).toHaveCount(0);
      await ownerPage.getByRole("button", { name: "Clear the Labels filter" }).click();
      expect
        .soft(labelFilterMs, "local Labels filter renders within 50 ms")
        .toBeLessThanOrEqual(50);

      // 3b. Scope / Group switch (`My tasks` over 10,000 Tasks)
      const groupSwitchMs = await ownerPage.evaluate(async () => {
        const radio = [...document.querySelectorAll('nav[aria-label="Views"] button')].find(
          (el) => el.textContent?.trim() === "My tasks",
        ) as HTMLElement | undefined;
        if (!radio) throw new Error("Missing My tasks tab");
        const start = performance.now();
        radio.click();
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        return performance.now() - start;
      });
      await taskViewTab(ownerPage, "All tasks").click();
      expect.soft(groupSwitchMs, "local group switch renders within 50 ms").toBeLessThanOrEqual(50);

      // `Updates` over the same Tasks, with enough of them unread to fill many screens.
      // The switch back to `All tasks` just above has to be over, or it counts here as well.
      await expect(taskViewTab(ownerPage, "All tasks")).toHaveAttribute("aria-current", "page");
      await ownerPage.evaluate(
        () => new Promise((resolve) => requestIdleCallback(resolve, { timeout: 1_000 })),
      );
      const updatesMs = await ownerPage.evaluate(async () => {
        const tab = document.querySelector<HTMLElement>(
          'nav[aria-label="Views"] button[aria-label^="Updates,"]',
        );
        if (!tab) throw new Error("Missing Updates tab");
        const start = performance.now();
        tab.click();
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        return performance.now() - start;
      });
      await expect(ownerPage.getByRole("heading", { name: /^Needs you/, level: 2 })).toHaveText(
        `Needs you${String(PERFORMANCE_UPDATES / 10)}`,
      );
      await taskViewTab(ownerPage, "All tasks").click();
      await expect(ownerPage.getByText("7000 open", { exact: true })).toBeVisible();
      expect.soft(updatesMs, "Updates opens within 50 ms").toBeLessThanOrEqual(50);

      // Measure the actual Label display switch over the same unfiltered 10,000 Tasks.
      await ownerPage.getByRole("button", { name: "Display" }).click();
      const labelGroupOption = ownerPage.getByRole("menuitemradio", { name: "Label", exact: true });
      const labelGroupMs = await labelGroupOption.evaluate(async (option) => {
        if (!(option instanceof HTMLElement)) throw new Error("Missing Label grouping option");
        const start = performance.now();
        option.click();
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        return performance.now() - start;
      });
      await expect(ownerPage.getByText("7000 open", { exact: true })).toBeVisible();
      const taskGroups = ownerPage.getByRole("region", { name: "Task groups" });
      await expect(taskGroups.getByRole("heading", { name: /Checkout\s*1000/ })).toBeVisible();
      await expect(
        taskGroups.getByText("Benchmark payment workflow task #9991", { exact: true }),
      ).toBeVisible();
      await taskGroups.evaluate((section) => {
        section.scrollTop = 36_041;
      });
      await expect(taskGroups.getByRole("heading", { name: /Safari\s*1000/ })).toBeVisible();
      await expect(
        taskGroups.getByText("Benchmark payment workflow task #9991", { exact: true }),
      ).toBeVisible();
      expect
        .soft(labelGroupMs, "local Label grouping renders within 50 ms")
        .toBeLessThanOrEqual(50);
      await ownerPage.getByRole("button", { name: "Display" }).click();
      await ownerPage.getByRole("menuitemradio", { name: "Status", exact: true }).click();
      await taskGroups.evaluate((section) => {
        section.scrollTop = 0;
      });

      // 3c. Offline/local Cmd+K search over 10,000 Tasks (identifier and title only, ADR-0065)
      await ownerPage.keyboard.press(OPEN_PALETTE);
      const paletteDialog = ownerPage.locator("[data-command-palette]");
      await expect(paletteDialog).toBeVisible();
      const searchMs = await ownerPage.evaluate(async () => {
        const input = document.querySelector<HTMLInputElement>(
          '[data-command-palette] [role="combobox"]',
        );
        if (!input) throw new Error("Missing command palette input");
        const nativeValueSetter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set;
        const start = performance.now();
        nativeValueSetter?.call(input, "Perf needle task #10000");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        return performance.now() - start;
      });
      await expect(paletteDialog.getByText("PAY-10000")).toBeVisible();
      await expect(paletteDialog.getByText("Perf needle task #10000")).toBeVisible();
      await expect(
        paletteDialog.getByText("Benchmark payment workflow task #9990", { exact: true }),
      ).toBeVisible();
      // Esc clears the query first, then closes (ADR-0065).
      await ownerPage.keyboard.press("Escape");
      await ownerPage.keyboard.press("Escape");
      await expect(paletteDialog).toBeHidden();
      expect.soft(searchMs, "local search renders within 50 ms").toBeLessThanOrEqual(50);

      // 4. BUDGET 4: Online remote edit visible <= 1,000 ms (with 10,000 Tasks loaded in BOTH contexts!).
      memberContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: SHOT_DPR,
      });
      const memberPage = await memberContext.newPage();
      await openWorkspaceUrl(memberPage, localEnv, service, mei.sessionToken, workspace.id);
      await expect(memberPage.locator('[data-slot="task-row"]').first()).toBeVisible({
        timeout: 10_000,
      });

      await ownerPage.keyboard.press("c");
      const createDialog = ownerPage.getByRole("dialog", { name: "New Task" });
      await createDialog
        .getByRole("textbox", { name: "Title" })
        .fill("Live 10k remote sync verification");
      await createDialog.getByRole("button", { name: "Status: Todo" }).click();
      // Changes requested is the first Started status in list order, so the new urgent Task is visible at the top.
      await ownerPage.getByRole("option", { name: "Changes requested" }).click();
      await createDialog.getByRole("button", { name: "Priority: Priority" }).click();
      await ownerPage.getByRole("menuitem", { name: "Urgent" }).click();

      const remoteEditStart = Date.now();
      await createDialog.getByRole("textbox", { name: "Title" }).press(`${MOD}+Enter`);
      await expect(memberPage.getByText("Live 10k remote sync verification")).toBeVisible({
        timeout: 1_000,
      });
      const remoteEditVisibleMs = Date.now() - remoteEditStart;
      expect.soft(remoteEditVisibleMs, "remote edit renders within 1 s").toBeLessThanOrEqual(1_000);

      const newTask = ownerPage.getByRole("link", { name: /Live 10k remote sync verification/ });
      await newTask.focus();
      await ownerPage.keyboard.press("l");
      const field = ownerPage
        .getByRole("dialog", { name: "Labels", exact: true })
        .getByRole("combobox");
      await field.fill("Checkout");
      const memberRow = memberPage.locator('[data-slot="task-row"]', {
        hasText: "Live 10k remote sync verification",
      });
      const remoteLabelStartedAt = Date.now();
      await field.press("Enter");
      await expect(memberRow.getByRole("button", { name: "Checkout", exact: true })).toBeVisible({
        timeout: 1_000,
      });
      const remoteLabelEditVisibleMs = Date.now() - remoteLabelStartedAt;
      expect
        .soft(remoteLabelEditVisibleMs, "remote label edit renders within 1 s")
        .toBeLessThanOrEqual(1_000);
      await field.press("Escape");

      // Capture DeskTaskList `first-load` design shot cleanly when SIGO_DESIGN_SHOTS is active.
      if (process.env.SIGO_DESIGN_SHOTS) {
        const shotContext = await browser.newContext({
          viewport: { width: 1440, height: 900 },
          deviceScaleFactor: SHOT_DPR,
        });
        try {
          const shotPage = await shotContext.newPage();
          await shotPage.routeWebSocket(/\/v1\/workspaces\/[^/]+\/sync/, (ws) => {
            const server = ws.connectToServer();
            let chunksForwarded = 0;
            ws.onMessage((msg) => server.send(msg));
            server.onMessage((msg) => {
              const text = typeof msg === "string" ? msg : "";
              if (text.includes("snapshot_chunk")) {
                chunksForwarded += 1;
                if (chunksForwarded <= 6) {
                  ws.send(msg);
                }
                return;
              }
              if (text.includes("snapshot_end") || text.includes("caught_up")) {
                return;
              }
              ws.send(msg);
            });
          });
          await openWorkspaceUrl(shotPage, localEnv, service, owner.sessionToken, workspace.id);
          await expect(shotPage.getByText("Getting Payments ready on this device")).toBeVisible({
            timeout: 10_000,
          });
          await expect(shotPage.getByText(/of 10,\d{3} Tasks/)).toBeVisible({ timeout: 10_000 });
          await recordDesignShot(shotPage, {
            board: "DeskTaskList",
            state: { platform: "web", tab: "tasks", state: "first-load" },
            theme: "light",
          });
        } finally {
          await shotContext.close();
        }
      }

      console.log(
        "SIGO-656_10K_BENCHMARK=" +
          JSON.stringify({
            seededTasks: seeded.seeded,
            firstLoadRenderMs,
            firstLoadWallMs,
            firstLoadProgressSeen: firstLoadProbe.progressSeen,
            comments: replica.comments,
            allStoredMs,
            firstViewMB: Math.round(replica.firstViewBytes / 1e5) / 10,
            deferredMB: Math.round(replica.deferredBytes / 1e5) / 10,
            diskMB: Math.round(replica.diskBytes / 1e5) / 10,
            cachedFirstPaintMs,
            cachedSkeletonSeen: cachedReloadProbe.skeletonSeen,
            filterMs: Math.round(filterMs * 10) / 10,
            labelFilterMs: Math.round(labelFilterMs * 10) / 10,
            assignableLabels: EXTRA_PERFORMANCE_LABELS + 2,
            labelGroupMs: Math.round(labelGroupMs * 10) / 10,
            groupSwitchMs: Math.round(groupSwitchMs * 10) / 10,
            updatesMs: Math.round(updatesMs * 10) / 10,
            searchMs: Math.round(searchMs * 10) / 10,
            remoteEditVisibleMs,
            remoteLabelEditVisibleMs,
          }),
      );

      await openTaskFilter(ownerPage, "Labels");
      const filter = ownerPage.getByRole("dialog", { name: "Filter by label", exact: true });
      const input = filter.getByRole("combobox");
      for (let index = 0; index < 18; index += 1) await input.press("ArrowDown");
      const activeId = await input.getAttribute("aria-activedescendant");
      const activeOption = filter.getByRole("option").and(filter.locator(`[id="${activeId}"]`));
      await expect(activeOption).toBeInViewport();
      await expect(activeOption).toHaveAttribute("aria-posinset", "19");
      await expect(activeOption).toHaveAttribute("aria-setsize", "501");
      await input.press("Enter");
      await expect(activeOption).toHaveAttribute("aria-selected", "true");
      await input.press("Escape");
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
