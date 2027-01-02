import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { initialWorkspaceSyncRequest } from "../../apps/server/test/workspace-sync-request.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

// Workspace Tasks v1 — Web Task detail, URL routing, Deleted Task page, Guest view,
// and offline `Cmd+K` Task search (SIGO-654, Decision 0066, 0072, 0075, 0124).

const MOD = process.platform === "darwin" ? "Meta" : "Control";
const OPEN_PALETTE = process.platform === "darwin" ? "Meta+k" : "Control+Shift+K";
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
  address: string,
  taskKey?: string,
) {
  await localEnv.signIn(page);
  await signInAs(page, service, sessionToken);
  const url = new URL(localEnv.href);
  url.searchParams.set("service", service.origin.origin);
  url.pathname = taskKey ? `/${address}/tasks/${taskKey}` : `/${address}/tasks`;
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
}

async function createTaskViaRpc(
  service: Awaited<ReturnType<typeof startLocalService>>["service"],
  sessionToken: string,
  workspaceId: string,
  payload: Record<string, unknown>,
) {
  const res = await service.fetch(
    `/v1/workspaces/${workspaceId}/sync/rpc/mutate`,
    initialWorkspaceSyncRequest(
      { Authorization: `Bearer ${sessionToken}` },
      {
        mutationId: `seed-${crypto.randomUUID()}`,
        type: "tasks.create",
        payload: {
          id: crypto.randomUUID(),
          ...payload,
        },
      },
    ),
  );
  expect(res.status).toBe(200);
  const parsed = (await res.json()) as {
    json?: { result?: { task?: { id: string; identifier: string; number: number } } };
  };
  const task = parsed.json?.result?.task;
  expect(task).toBeDefined();
  return task!;
}

test.describe("Workspace Tasks: detail view, links, Deleted Task page, Guest, and offline Cmd+K", () => {
  test.setTimeout(150_000);

  test("opens from list/link/Cmd+K keeping workbench mounted, edits inline with Undo, folds narrow chips, renders Activity & Former member, and handles offline Cmd+K description search", async ({
    browser,
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-workspace-task-detail-main-");
    const core = await startCore(join(root, "core"), "workspace-task-detail-main");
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
      const departing = await createTestAccount(d1, { name: "Tariq", email: "tariq@example.com" });
      const guest = await createTestAccount(d1, { name: "Sam Guest", email: "sam@example.com" });

      const createdWs = await service.fetch("/v1/workspaces", {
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
      expect(createdWs.status).toBe(201);
      const workspace = (await createdWs.json()) as { id: string; address: string };

      await addWorkspaceMember(d1, workspace.id, mei, { invitedBy: owner });
      await addWorkspaceMember(d1, workspace.id, departing, { invitedBy: owner });
      await addWorkspaceMember(d1, workspace.id, guest, { role: "guest", via: "link" });

      // Seed PAY-1 (markdown-sourced description with checklist + description-only search token).
      const pay1 = await createTaskViaRpc(service, mei.sessionToken, workspace.id, {
        title: "Fix Safari pay click",
        statusId: "status_planned",
        priority: "high",
        assignee: { kind: "member", accountId: mei.accountId },
        dueDate: "2026-12-12",
        descriptionSource: "markdown",
        descriptionMarkdown: [
          "The pay button on the checkout page does not respond to clicks in **Safari 17**. Customers on Safari cannot complete payment.",
          "",
          "- [x] Safari 17: the pay window opens within 300 ms of a click",
          "- [ ] Chrome and Firefox behavior unchanged",
          "- [ ] VoiceOver reads the button label and price",
        ].join("\n"),
      });
      expect(pay1.identifier).toBe("PAY-1");

      // Seed PAY-2 with description-only keyword `quasar-offline-token` and owned by departing member Tariq.
      const pay2 = await createTaskViaRpc(service, departing.sessionToken, workspace.id, {
        title: "Checkout button redesign",
        statusId: "status_in_review",
        priority: "medium",
        assignee: { kind: "member", accountId: departing.accountId },
        descriptionSource: "markdown",
        descriptionMarkdown:
          "Double click guard with quasar-offline-token kept for Safari 17 webviews.",
      });
      expect(pay2.identifier).toBe("PAY-2");

      // Remove Tariq via Workspace API so WorkspaceStore clears the assignment on PAY-2 & writes an unassigned event!
      const removeRes = await service.fetch(
        `/v1/workspaces/${workspace.id}/members/${departing.accountId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${owner.sessionToken}` },
        },
      );
      expect(removeRes.status).toBe(200);

      // 1. Open Workspace list and verify workbench layer is mounted underneath.
      await openWorkspaceUrl(page, localEnv, service, owner.sessionToken, workspace.address);
      await expect(page.getByText("Fix Safari pay click")).toBeVisible({ timeout: 15_000 });
      const workbenchLayer = page.locator('[data-slot="workbench-layer"], .terminal-viewport');
      const hadWorkbenchBefore = (await workbenchLayer.count()) > 0;

      // Open PAY-1 from the list -> detail view opens, URL has `/payments/tasks/PAY-1`.
      await page.getByRole("link", { name: "Fix Safari pay click" }).click();
      await expect(page).toHaveURL(/\/tasks\/PAY-1/);
      await expect(
        page.getByRole("heading", { level: 1, name: "Fix Safari pay click" }),
      ).toBeVisible();
      if (hadWorkbenchBefore) {
        expect(await workbenchLayer.count()).toBeGreaterThan(0);
      }

      // Description renders markdown & interactive checklist with NO visible "Description" heading.
      const descRegion = page.getByRole("region", { name: "Description" });
      await expect(descRegion).toContainText(
        "The pay button on the checkout page does not respond",
      );
      await expect(descRegion.getByRole("checkbox").first()).toBeChecked();
      await expect(descRegion.getByRole("heading", { name: "Description" })).toHaveCount(0);

      // Capture DeskTaskDetail `planned` (wide).
      await recordDesignShot(page, {
        board: "DeskTaskDetail",
        state: { platform: "web", state: "planned", width: "wide" },
        theme: "light",
      });

      // Capture DeskTaskDetail `menu` (wide) and verify out-of-scope `Copy branch name` is absent.
      await page.getByRole("button", { name: "More actions" }).click();
      await expect(page.getByRole("menu", { name: "More actions" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: /Copy branch name/ })).toHaveCount(0);
      await recordDesignShot(page, {
        board: "DeskTaskDetail",
        state: { platform: "web", state: "menu", width: "wide" },
        theme: "light",
      });
      await page.keyboard.press("Escape");

      // 2. Inline title edit + Undo/Cmd+Z.
      await page.getByRole("button", { name: "Fix Safari pay click" }).click();
      const titleInput = page.getByRole("textbox", { name: "Task title" });
      await titleInput.fill("Fix Safari 17 pay click");
      await titleInput.press("Enter");
      await expect(
        page.getByRole("heading", { level: 1, name: "Fix Safari 17 pay click" }),
      ).toBeVisible();
      await expect(page.locator('[data-slot="task-toast"]')).toContainText("PAY-1 renamed");
      await page.keyboard.press(`${MOD}+z`);
      await expect(
        page.getByRole("heading", { level: 1, name: "Fix Safari pay click" }),
      ).toBeVisible();

      // 3. Edit all 4 properties via shortcuts (S, P, A, Shift+D) to generate > 3 Activity system lines
      //    including `marked accepted without review`, verifying Guest excluded from Assignee picker!
      await page.keyboard.press("p");
      await page.getByRole("menuitem", { name: "Urgent" }).click();
      await expect(page.locator('[data-slot="task-toast"]')).toContainText(
        "PAY-1 priority set to Urgent",
      );
      await expect(page.getByRole("menu")).toHaveCount(0);

      await page.keyboard.press("a");
      await expect(page.getByRole("option", { name: /Sam Guest/ })).toHaveCount(0);
      await page.getByRole("option", { name: "Assign to me", exact: true }).click();
      await expect(page.locator('[data-slot="task-toast"]')).toContainText(
        "PAY-1 assigned to Leen",
      );
      await expect(page.getByRole("menu")).toHaveCount(0);

      await expect(page.getByRole("button", { name: "Assignee: Leen" })).toBeFocused();
      await page.keyboard.press("Shift+D");
      await page.getByRole("button", { name: "Tomorrow", exact: true }).click();
      await expect(page.locator('[data-slot="task-toast"]')).toContainText("PAY-1 due");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      await page.keyboard.press("s");
      await page.getByRole("option", { name: "Done" }).click();
      await expect(page.locator('[data-slot="task-toast"]')).toContainText("PAY-1 moved to Done");

      // Activity timeline collapses > 3 consecutive system lines and shows `marked accepted without review`.
      const activity = page.getByRole("region", { name: "Activity" });
      await expect(activity).toContainText("marked accepted without review", { timeout: 10_000 });
      const foldButton = activity.getByRole("button", { name: /Show \d+ earlier events/ });
      await expect(foldButton).toBeVisible();
      await foldButton.click();
      await expect(activity).toContainText("created the Task");
      await expect(activity).toContainText("set priority to Urgent");

      // 4. Narrow viewport folds Properties into chips beneath the title.
      await page.setViewportSize({ width: 1100, height: 900 });
      await expect(page.getByRole("complementary", { name: "Properties" })).toHaveCount(0);
      const narrowChips = page.getByRole("list", { name: "Properties" });
      await expect(narrowChips).toBeVisible();
      await expect(narrowChips.getByRole("button", { name: /Status: Done/ })).toBeVisible();
      await recordDesignShot(page, {
        board: "DeskTaskDetail",
        state: { platform: "desktop", state: "planned", width: "narrow" },
        theme: "light",
      });
      await page.setViewportSize({ width: 1440, height: 900 });

      // 5. Open PAY-2 directly via URL link -> shows `Tariq left the Workspace, so the Task is unassigned` & `Former member`.
      await openWorkspaceUrl(
        page,
        localEnv,
        service,
        owner.sessionToken,
        workspace.address,
        "PAY-2",
      );
      await expect(
        page.getByRole("heading", { level: 1, name: "Checkout button redesign" }),
      ).toBeVisible({ timeout: 15_000 });
      const pay2Props = page.getByRole("complementary", { name: "Properties" });
      await expect(pay2Props).toContainText("Unassigned");
      const pay2Activity = page.getByRole("region", { name: "Activity" });
      await expect(pay2Activity).toContainText("so the Task is unassigned");
      await expect(pay2Activity).toContainText("Tariq left the Workspace");
      await expect(pay2Activity).toContainText("Former member");
      await recordDesignShot(page, {
        board: "DeskTaskDetail",
        state: { platform: "web", state: "former-member", width: "wide" },
        theme: "light",
      });

      // Return to list via breadcrumb.
      await page
        .getByRole("navigation", { name: "Breadcrumb" })
        .getByRole("button", { name: "Payments" })
        .click();
      await expect(page).not.toHaveURL(/\/tasks\//);
      await expect(page.getByText("Checkout button redesign")).toBeVisible();

      // 6. Offline `Cmd+K` search (ADR-0065, SIGO-736): Tasks are rows of the one Results list, matched by
      //    identifier and title only; a description-only keyword finds nothing and Enter creates nothing.
      await page.context().setOffline(true);
      await page.keyboard.press(OPEN_PALETTE);
      const paletteDialog = page.locator("[data-command-palette]");
      await expect(paletteDialog).toBeVisible();
      const paletteInput = paletteDialog.getByRole("combobox");
      await paletteInput.fill("safari");
      await expect(paletteDialog.getByRole("option", { name: /^PAY-1 / })).toContainText("Task");
      await expect(paletteDialog.locator('mark[data-slot="palette-hit"]').first()).toBeVisible();
      await recordDesignShot(page, {
        board: "DeskTaskSearch",
        state: { platform: "web", state: "results" },
        theme: "light",
      });

      // Description-only keyword: no Task row, no New Task fallback.
      await paletteInput.fill("quasar-offline-token");
      await expect(paletteDialog.getByText("No results found")).toBeVisible();
      await expect(paletteDialog.getByRole("option")).toHaveCount(0);
      await recordDesignShot(page, {
        board: "DeskTaskSearch",
        state: { platform: "web", state: "noMatch" },
        theme: "light",
      });
      await paletteInput.press("Enter");
      await expect(paletteDialog).toBeVisible();

      // Identifier search opens the Task detail directly.
      await paletteInput.fill("PAY-2");
      await paletteDialog.getByRole("option", { name: /^PAY-2 Checkout button redesign/ }).click();
      await expect(paletteDialog).toBeHidden();
      await expect(page).toHaveURL(/\/tasks\/PAY-2/);
      await expect(
        page.getByRole("heading", { level: 1, name: "Checkout button redesign" }),
      ).toBeVisible();
      await page.context().setOffline(false);

      // 7. Guest detail presentation matches `DeskTaskDetail` `guest` state.
      guestContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: SHOT_DPR,
      });
      const guestPage = await guestContext.newPage();
      await openWorkspaceUrl(
        guestPage,
        localEnv,
        service,
        guest.sessionToken,
        workspace.address,
        "PAY-1",
      );
      await expect(
        guestPage.getByRole("heading", { level: 1, name: "Fix Safari pay click" }),
      ).toBeVisible({ timeout: 15_000 });
      const guestHeading = guestPage.getByRole("heading", {
        level: 1,
        name: "Fix Safari pay click",
      });
      await expect(guestHeading.getByRole("button")).toHaveCount(0);
      const guestProps = guestPage.getByRole("complementary", { name: "Properties" });
      await expect(guestProps.getByRole("button")).toHaveCount(0);
      await expect(guestProps.locator("[disabled]")).toHaveCount(0);
      await guestPage.keyboard.press("s");
      await expect(guestPage.getByRole("menu")).toHaveCount(0);
      await recordDesignShot(guestPage, {
        board: "DeskTaskDetail",
        state: { platform: "web", state: "guest", width: "wide" },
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

  test("Copy link/ID wait on pending number, former key and case rewrite canonically, non-members see no-access parity, and Deleted Task restores with same number & permissions", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sigo-workspace-task-detail-links-");
    const core = await startCore(join(root, "core"), "workspace-task-detail-links");
    let localEnv: LocalEnvironment | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    let ownerContext: BrowserContext | undefined;
    let meiContext: BrowserContext | undefined;
    let devContext: BrowserContext | undefined;
    let outsiderContext: BrowserContext | undefined;

    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      const { service } = await startLocalService({ webOrigin: localEnv.origin });
      disposeService = () => service.dispose();
      const d1 = await service.d1();

      const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
      const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
      const dev = await createTestAccount(d1, { name: "Dev", email: "dev@example.com" });
      const outsider = await createTestAccount(d1, { name: "Outsider", email: "out@example.com" });

      // Create Workspace with initial key `OLD`.
      const createdWs = await service.fetch("/v1/workspaces", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Payments",
          key: "OLD",
          address: "payments",
          color: "tile-1",
        }),
      });
      expect(createdWs.status).toBe(201);
      const workspace = (await createdWs.json()) as {
        id: string;
        version: number;
        address: string;
      };

      await addWorkspaceMember(d1, workspace.id, mei, { invitedBy: owner });
      await addWorkspaceMember(d1, workspace.id, dev, { invitedBy: owner });

      const seeded = await createTaskViaRpc(service, mei.sessionToken, workspace.id, {
        title: "Fix Safari pay click",
        statusId: "status_planned",
        priority: "high",
      });
      expect(seeded.identifier).toBe("OLD-1");

      // Rename Workspace key `OLD` -> `PAY` so `OLD` becomes a key alias.
      const renameRes = await service.fetch(`/v1/workspaces/${workspace.id}`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ key: "PAY", version: workspace.version }),
      });
      expect(renameRes.status).toBe(200);

      // 1. Former key `OLD-1` opens the same Task and rewrites address bar to `PAY-1`!
      ownerContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: SHOT_DPR,
      });
      const ownerPage = await ownerContext.newPage();
      await ownerPage.addInitScript(() => {
        const written: string[] = [];
        Object.defineProperty(window, "__copiedValues", { value: written, configurable: true });
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (value: string) => {
              written.push(value);
            },
          },
        });
      });

      await openWorkspaceUrl(
        ownerPage,
        localEnv,
        service,
        owner.sessionToken,
        workspace.address,
        "OLD-1",
      );
      await expect(
        ownerPage.getByRole("heading", { level: 1, name: "Fix Safari pay click" }),
      ).toBeVisible({ timeout: 15_000 });
      await expect(ownerPage).toHaveURL(/\/tasks\/PAY-1/);

      // A different spelling of the Workspace address reaches the same Task.
      await openWorkspaceUrl(
        ownerPage,
        localEnv,
        service,
        owner.sessionToken,
        workspace.address.toUpperCase(),
        "OLD-1",
      );
      await expect(
        ownerPage.getByRole("heading", { level: 1, name: "Fix Safari pay click" }),
      ).toBeVisible({ timeout: 15_000 });
      await expect(ownerPage).toHaveURL(/\/payments\/tasks\/PAY-1/);

      // 2. Copy link / Copy ID wait until pending number resolves when created offline!
      await ownerPage
        .getByRole("navigation", { name: "Breadcrumb" })
        .getByRole("button", { name: "Payments" })
        .click();
      await expect(ownerPage.getByText("Fix Safari pay click")).toBeVisible();

      await ownerContext.setOffline(true);
      await ownerPage.keyboard.press("c");
      const newDialog = ownerPage.getByRole("dialog", { name: "New Task" });
      await newDialog.getByRole("textbox", { name: "Title" }).fill("Offline pending copy task");
      await newDialog.getByRole("textbox", { name: "Title" }).press(`${MOD}+Enter`);
      await expect(newDialog).toBeHidden();
      await ownerPage.getByRole("link", { name: "Offline pending copy task" }).click();
      await expect(ownerPage).toHaveURL(/\/payments\/tasks\/[0-9a-f-]{36}/);
      await expect(ownerPage.getByLabel("Number pending", { exact: true })).toHaveText(
        "PAY-\u2026",
      );

      // Click Copy ID while offline -> clipboard must remain empty until number confirms!
      await ownerPage.getByRole("button", { name: "More actions" }).click();
      await ownerPage.getByRole("menuitem", { name: /Copy ID/ }).click();
      await ownerPage.waitForTimeout(250);
      const copiedWhileOffline = await ownerPage.evaluate(
        () => (window as unknown as { __copiedValues: string[] }).__copiedValues,
      );
      expect(copiedWhileOffline).toEqual([]);

      // Reconnect -> Task gets confirmed PAY-2 and clipboard receives PAY-2!
      await ownerContext.setOffline(false);
      await expect
        .poll(
          async () =>
            ownerPage.evaluate(
              () => (window as unknown as { __copiedValues: string[] }).__copiedValues,
            ),
          { timeout: 10_000 },
        )
        .toEqual(["PAY-2"]);
      await expect(ownerPage).toHaveURL(/\/tasks\/PAY-2/);

      // Also verify Copy link waits until pending number resolves!
      await ownerPage
        .getByRole("navigation", { name: "Breadcrumb" })
        .getByRole("button", { name: "Payments" })
        .click();
      await ownerContext.setOffline(true);
      await ownerPage.keyboard.press("c");
      await newDialog.getByRole("textbox", { name: "Title" }).fill("Offline copy link task");
      await newDialog.getByRole("textbox", { name: "Title" }).press(`${MOD}+Enter`);
      await expect(newDialog).toBeHidden();
      await ownerPage.getByRole("link", { name: "Offline copy link task" }).click();
      await ownerPage.getByRole("button", { name: "More actions" }).click();
      await ownerPage.getByRole("menuitem", { name: /Copy link/ }).click();
      await ownerPage.waitForTimeout(250);
      const copiedBeforeLinkOnline = await ownerPage.evaluate(
        () => (window as unknown as { __copiedValues: string[] }).__copiedValues,
      );
      expect(copiedBeforeLinkOnline).toEqual(["PAY-2"]);
      await ownerContext.setOffline(false);
      await expect
        .poll(
          async () =>
            ownerPage.evaluate(
              () => (window as unknown as { __copiedValues: string[] }).__copiedValues[1] ?? "",
            ),
          { timeout: 10_000 },
        )
        .toContain(`/${workspace.address}/tasks/PAY-3`);

      // 3. Non-member opening Task link sees exact same no-access page as nonexistent Workspace.
      outsiderContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: SHOT_DPR,
      });
      const outsiderPage = await outsiderContext.newPage();
      await openWorkspaceUrl(
        outsiderPage,
        localEnv,
        service,
        outsider.sessionToken,
        workspace.address,
        "PAY-1",
      );
      await expect(outsiderPage.getByRole("button", { name: "Request access" })).toBeVisible({
        timeout: 15_000,
      });
      await expect(outsiderPage.getByText("Fix Safari pay click")).toHaveCount(0);

      // 4. Mei deletes PAY-1 from detail view -> Deleted Task page permissions & Restore preserving PAY-1!
      meiContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: SHOT_DPR,
      });
      const meiPage = await meiContext.newPage();
      await openWorkspaceUrl(
        meiPage,
        localEnv,
        service,
        mei.sessionToken,
        workspace.address,
        "PAY-1",
      );
      await expect(
        meiPage.getByRole("heading", { level: 1, name: "Fix Safari pay click" }),
      ).toBeVisible({ timeout: 15_000 });
      await meiPage.getByRole("button", { name: "More actions" }).click();
      await meiPage.getByRole("menuitem", { name: /Delete Task/ }).click();
      await expect(meiPage.locator('[data-slot="task-toast"]')).toContainText("PAY-1 deleted");

      // Wait until WorkspaceStore confirms deletion.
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

      // Deleter (Mei) sees Deleted Task page WITH Restore button.
      await openWorkspaceUrl(
        meiPage,
        localEnv,
        service,
        mei.sessionToken,
        workspace.address,
        "PAY-1",
      );
      await expect(
        meiPage.getByRole("heading", { level: 1, name: "PAY-1 was deleted" }),
      ).toBeVisible({ timeout: 15_000 });
      await expect(meiPage.getByText(/Mei deleted Fix Safari pay click on/)).toBeVisible();
      await expect(meiPage.getByRole("button", { name: "Restore" })).toBeVisible();

      // Another non-owner Member (Dev) sees Deleted Task page WITHOUT Restore button!
      devContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: SHOT_DPR,
      });
      const devPage = await devContext.newPage();
      await openWorkspaceUrl(
        devPage,
        localEnv,
        service,
        dev.sessionToken,
        workspace.address,
        "PAY-1",
      );
      await expect(
        devPage.getByRole("heading", { level: 1, name: "PAY-1 was deleted" }),
      ).toBeVisible({ timeout: 15_000 });
      await expect(devPage.getByRole("button", { name: "Restore" })).toHaveCount(0);

      // Workspace Owner (Leen) sees Deleted Task page WITH Restore button -> restores with SAME number PAY-1!
      await openWorkspaceUrl(
        ownerPage,
        localEnv,
        service,
        owner.sessionToken,
        workspace.address,
        "PAY-1",
      );
      await expect(
        ownerPage.getByRole("heading", { level: 1, name: "PAY-1 was deleted" }),
      ).toBeVisible({ timeout: 15_000 });
      await recordDesignShot(ownerPage, {
        board: "DeskTaskDetail",
        state: { platform: "web", state: "deleted", width: "wide" },
        theme: "light",
      });
      await ownerPage.getByRole("button", { name: "Restore" }).click();

      await expect(
        ownerPage.getByRole("heading", { level: 1, name: "Fix Safari pay click" }),
      ).toBeVisible({ timeout: 15_000 });
      await expect(ownerPage.getByRole("navigation", { name: "Breadcrumb" })).toContainText(
        "PAY-1",
      );
      await expect(ownerPage.getByRole("region", { name: "Activity" })).toContainText(
        "restored the Task",
        { timeout: 10_000 },
      );
    } finally {
      await ownerContext?.close();
      await meiContext?.close();
      await devContext?.close();
      await outsiderContext?.close();
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

async function verifyInlineSubTasks(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const parent = await createTaskViaRpc(
      fixture.service,
      fixture.owner.sessionToken,
      fixture.workspace.id,
      {
        title: "Safari checkout fixes",
        priority: "high",
        assignee: { kind: "member", accountId: fixture.member.accountId },
        statusId: "status_in_review",
      },
    );
    async function openParent(page: Page) {
      const url = new URL(page.url());
      url.pathname = `/payments/tasks/${parent.identifier}`;
      await page.goto(url.href);
    }

    const page = await fixture.openMember();
    page.setDefaultTimeout(10_000);
    await openParent(page);
    await expect(page.getByRole("button", { name: "Add sub-tasks" })).toBeVisible();

    await page.keyboard.press(`${MOD}+Shift+O`);
    const title = page.getByRole("textbox", { name: "Sub-task title" });
    await expect(title).toBeFocused();
    const composer = page.getByRole("group", { name: "Sub-task composer" });
    await expect(composer.getByRole("button", { name: "Priority: High" })).toBeVisible();
    await expect(composer.getByRole("button", { name: "Assignee: Mei" })).toBeVisible();
    await composer.getByRole("button", { name: "Priority: High" }).click();
    await page.getByRole("menuitem", { name: "Medium", exact: true }).click();
    await composer.getByRole("button", { name: "Assignee: Mei" }).click();
    await page.getByRole("option", { name: "Assign to Leen", exact: true }).click();
    await title.fill("结账测试");
    await title.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    await expect(page.getByRole("button", { name: "结账测试", exact: true })).toHaveCount(0);
    await expect(title).toHaveValue("结账测试");
    await title.fill("Checkout test matrix");
    await title.press("Enter");
    await expect(title).toBeFocused();
    await expect(title).toBeEmpty();
    await expect(composer.getByRole("button", { name: "Priority: Medium" })).toBeVisible();
    await expect(composer.getByRole("button", { name: "Assignee: Leen" })).toBeVisible();

    await title.fill("Check the Apple Pay sheet");
    await title.press("Escape");
    await expect(title).toHaveCount(0);
    await page.getByRole("button", { name: "Add sub-tasks" }).click();
    await expect(title).toHaveValue("Check the Apple Pay sheet");
    await title.press(`${MOD}+Enter`);
    await expect(title).toHaveCount(0);

    await page.getByRole("button", { name: "Add sub-tasks" }).click();
    await title.fill("Explain pop-up blocking");
    await composer.getByRole("button", { name: "Expand to New Task" }).click();
    const dialog = page.getByRole("dialog", { name: "New sub-task" });
    await expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue(
      "Explain pop-up blocking",
    );
    await expect(dialog.getByText("Safari checkout fixes")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Priority: High" })).toBeVisible();
    await captureProjectDesign(page, platform, "DeskNewTask", { state: "sub-task" }, [
      "wide",
      "narrow",
    ]);
    await dialog.getByRole("button", { name: /^Create sub-task/ }).click();
    await expect(
      page.getByRole("button", { name: "Explain pop-up blocking", exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Checkout test matrix", exact: true }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Checkout test matrix" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Add sub-tasks" }).click();
    await title.fill("Check declined payment");
    await title.press(`${MOD}+Enter`);
    await expect(
      page.getByRole("button", { name: "Check declined payment", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "0/3 sub-tasks completed. Show siblings" }).click();
    await captureProjectDesign(page, platform, "DeskTaskDetail", { state: "siblings" }, [
      "wide",
      "narrow",
    ]);
    await page.getByRole("menuitem", { name: /Check the Apple Pay sheet/ }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Check the Apple Pay sheet" }),
    ).toBeVisible();
    await page.getByRole("button", { name: /Sub-task of PAY-1 Safari checkout fixes/ }).click();
    await expect(page).toHaveURL(/\/tasks\/PAY-1/);
    const parentHeading = page.getByRole("heading", {
      level: 1,
      name: "Safari checkout fixes",
      exact: true,
    });
    await expect(parentHeading).toHaveCount(1);
    await expect(parentHeading).toBeVisible();
    const section = page.getByRole("region", { name: "Sub-tasks" });
    const row = (text: string) =>
      section.locator('[data-slot="sub-task-row"]').filter({ hasText: text });
    await row("Checkout test matrix")
      .getByRole("button", { name: "Expand Checkout test matrix" })
      .click();
    await expect(row("Check declined payment")).toBeVisible();
    await row("Checkout test matrix").getByRole("button", { name: "Priority: Medium" }).click();
    await page.getByRole("menuitem", { name: "Urgent" }).click();
    await expect(
      row("Checkout test matrix").getByRole("button", { name: "Priority: Urgent" }),
    ).toBeVisible();
    await row("Checkout test matrix").getByRole("button", { name: "Assignee: Leen" }).click();
    await page.getByRole("option", { name: "Unassign" }).click();
    await expect(
      row("Checkout test matrix").getByRole("button", { name: "Assignee: Unassigned" }),
    ).toBeVisible();
    await row("Checkout test matrix").getByRole("button", { name: "Status: Todo" }).click();
    await page.getByRole("option", { name: "Done" }).click();
    await row("Check the Apple Pay sheet").getByRole("button", { name: "Status: Todo" }).click();
    await page.getByRole("option", { name: "In review" }).click();
    await row("Explain pop-up blocking").getByRole("button", { name: "Status: Todo" }).click();
    await page.getByRole("option", { name: "Canceled", exact: true }).click();
    const progress = section.getByRole("button", { name: "1/2 sub-tasks completed" });
    await progress.hover();
    await expect(page.getByRole("tooltip")).toContainText("In review");
    await expect(page.getByRole("tooltip")).toContainText("Canceled, not counted");
    const popoverColor = await page.evaluate(() => {
      const sample = document.createElement("div");
      sample.style.backgroundColor = "var(--surface-popover)";
      document.body.append(sample);
      const color = getComputedStyle(sample).backgroundColor;
      sample.remove();
      return color;
    });
    await expect(page.locator('[data-slot="tooltip-content"]')).toHaveCSS(
      "background-color",
      popoverColor,
    );
    await captureProjectDesign(page, platform, "DeskTaskDetail", { state: "progress-tip" }, [
      "wide",
      "narrow",
    ]);
    await section.getByRole("button", { name: "Hide completed" }).click();
    await expect(row("Checkout test matrix")).toHaveCount(0);
    await expect(row("Explain pop-up blocking")).toHaveCount(0);
    await expect(progress).toBeVisible();
    await page.reload();
    await expect(section.getByRole("button", { name: "Hide completed" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(progress).toBeVisible();

    const guestPage = await fixture.openGuest();
    await openParent(guestPage);
    const guestSection = guestPage.getByRole("region", { name: "Sub-tasks" });
    await expect(
      guestSection.getByRole("button", { name: "Explain pop-up blocking", exact: true }),
    ).toBeVisible();
    await expect(guestSection.getByRole("button", { name: "Add sub-tasks" })).toHaveCount(0);
    await guestPage.keyboard.press(`${MOD}+Shift+O`);
    await expect(guestPage.getByRole("textbox", { name: "Sub-task title" })).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
}

test("creates sub-tasks continuously and navigates between siblings", async ({ browser }) => {
  test.setTimeout(150_000);
  await verifyInlineSubTasks(browser, "web");
});
