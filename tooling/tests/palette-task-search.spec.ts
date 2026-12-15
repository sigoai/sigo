import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page, type Request } from "@playwright/test";

import { createTestAccount, type TestAccount } from "../../apps/server/test/accounts.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import {
  TASK_SYNC_COLLECTIONS,
  createTaskOptimistically,
} from "../../contexts/tasks/src/client.ts";
import { TASKS_SEARCH_PATH } from "../../contexts/tasks/src/contract.ts";
import { openWorkspaceSyncSession } from "../../contexts/workspaces/src/client.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// Account-wide Task search in the Command palette (SIGO-742, ADR-0065): Tasks of a Workspace this device never opened
// are found while typing; opening the palette sends nothing; late, refused, and stale answers never replace local rows;
// a picked row holds through remote reordering, and once it leaves, Enter runs nothing.
// Expected rows come from Tasks written through the real `WorkspaceStore` sync API, not from the Web bundle.

const OPEN_PALETTE = process.platform === "darwin" ? "Meta+k" : "Control+Shift+K";

async function createWorkspace(
  service: TestService,
  owner: TestAccount,
  name: string,
  key: string,
) {
  const created = await service.fetch("/v1/workspaces", {
    method: "POST",
    headers: { Authorization: `Bearer ${owner.sessionToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name, key, color: "tile-1" }),
  });
  expect(created.status).toBe(201);
  return (await created.json()) as { id: string };
}

async function seedTasks(
  service: TestService,
  owner: TestAccount,
  workspaceId: string,
  titles: readonly string[],
  parentTitle?: string,
) {
  const session = openWorkspaceSyncSession({
    workspaceId,
    serviceOrigin: service.origin.origin,
    getToken: () => owner.sessionToken,
    collections: TASK_SYNC_COLLECTIONS,
  });
  try {
    await session.ready;
    for (const title of titles) await createTaskOptimistically(session, { title }).confirmed;
    if (parentTitle) {
      const parent = await createTaskOptimistically(session, { title: parentTitle }).confirmed;
      await createTaskOptimistically(session, {
        title: "Confirm webhook coverage",
        parentTaskId: parent.id,
      }).confirmed;
    }
  } finally {
    session.close();
  }
}

function isSearch(request: Request) {
  return new URL(request.url()).pathname === TASKS_SEARCH_PATH;
}

const paletteOf = (page: Page) => page.getByRole("dialog", { name: "Command palette" });
const selectedRow = (page: Page) => paletteOf(page).locator('[cmdk-item][aria-selected="true"]');

test.describe("Command palette: account-wide Task search (SIGO-742)", () => {
  test.setTimeout(150_000);
  test.use({ viewport: { width: 1440, height: 900 } });

  test("finds Tasks of unopened Workspaces, merges them with local rows, and drops stale or unauthorized answers", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-palette-task-search-");
    const core = await startCore(join(root, "core"), "palette-task-search");
    let localEnv: LocalEnvironment | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      const { service } = await startLocalService({ webOrigin: localEnv.origin });
      disposeService = () => service.dispose();
      const d1 = await service.d1();
      const leen = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
      const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
      const eve = await createTestAccount(d1, { name: "Eve", email: "eve@example.com" });

      const payments = await createWorkspace(service, leen, "Payments", "PAY");
      const ops = await createWorkspace(service, mei, "Ops", "OPS");
      const docs = await createWorkspace(service, mei, "Docs", "DOC");
      const secret = await createWorkspace(service, eve, "Secret", "SEC");
      await addWorkspaceMember(d1, ops.id, leen, { invitedBy: mei });
      await addWorkspaceMember(d1, docs.id, leen, { invitedBy: mei });
      await seedTasks(service, leen, payments.id, ["Checkout redesign", "Operations sweep audit"]);
      await seedTasks(
        service,
        mei,
        ops.id,
        ["Checkout alerts", "Rotate keys"],
        "Make notifications reliable",
      );
      await seedTasks(service, mei, docs.id, ["Release notes draft"]);
      await seedTasks(service, eve, secret.id, ["Checkout secret plan"]);

      // Leen opens Payments only; Ops was never opened on this device.
      await localEnv.signIn(page);
      await signInAs(page, service, leen.sessionToken);
      await page.goto(
        `${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}&workspaces=${encodeURIComponent(payments.id)}`,
        { waitUntil: "domcontentloaded" },
      );
      await expect(page.getByRole("button", { name: "Payments, switch Workspace" })).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByText("Checkout redesign")).toBeVisible({ timeout: 15_000 });

      const searches: string[] = [];
      page.on("request", (request) => {
        if (isSearch(request)) searches.push(new URL(request.url()).searchParams.get("q") ?? "");
      });

      // Opening the palette sends no search, and one letter is not worth one.
      await page.keyboard.press(OPEN_PALETTE);
      const palette = paletteOf(page);
      await expect(palette).toBeVisible();
      const search = palette.getByRole("combobox");
      await search.fill("c");
      await expect(palette.locator('[data-kind="task"]').first()).toBeVisible();
      await page.waitForTimeout(500);
      expect(searches).toEqual([]);

      // Typing searches every Workspace Leen belongs to: Ops Tasks join the local Payments rows; Secret never shows.
      await search.fill("checkout");
      const opsRow = palette.locator('[data-kind="task"]', { hasText: "OPS-1 Checkout alerts" });
      await expect(opsRow).toBeVisible();
      await expect(opsRow.locator('[data-slot="palette-subtitle"]')).toHaveText("Ops");
      // PAY-1 is local and remote at once, but appears as one row.
      await expect(palette.locator('[data-kind="task"]', { hasText: "PAY-1" })).toHaveCount(1);
      await expect(palette.getByText("Checkout secret plan")).toHaveCount(0);
      expect(searches).toEqual(["checkout"]);

      // Remote sub-tasks carry parent context even though Ops has no local replica on this device.
      await search.fill("Confirm webhook coverage");
      const subTask = palette.locator('[data-kind="task"]', {
        hasText: "OPS-4 Confirm webhook coverage",
      });
      await expect(subTask.locator('[data-slot="task-parent-title"]')).toHaveText(
        "Make notifications reliable",
      );
      await expect(subTask.locator('[data-slot="task-parent-title"]')).toHaveAttribute(
        "title",
        "OPS-3 Make notifications reliable",
      );

      // Late remote prefix matches (OPS-1, OPS-2) land above the local fuzzy match (PAY-2 Operations sweep audit),
      // while the row the user moved to before they arrived stays selected.
      let releaseOps: (() => void) | undefined;
      await page.route(
        (url) => url.pathname === TASKS_SEARCH_PATH && url.searchParams.get("q") === "ops",
        async (route) => {
          await new Promise<void>((resolve) => {
            releaseOps = resolve;
          });
          await route.continue();
        },
      );
      await search.fill("ops");
      const localRow = palette.locator('[data-kind="task"]', { hasText: "PAY-2 Operations" });
      await expect(localRow).toBeVisible();
      await expect.poll(() => releaseOps !== undefined).toBe(true);
      await localRow.hover();
      await expect(selectedRow(page)).toContainText("PAY-2 Operations sweep audit");
      releaseOps?.();
      // The Ops Workspace itself is an exact match above them (SIGO-739); compare Task rows only.
      const rows = palette.locator('[data-kind="task"]');
      await expect(rows.first()).toContainText("OPS-");
      await expect(
        palette.locator('[data-kind="task"]', { hasText: "OPS-2 Rotate keys" }),
      ).toBeVisible();
      await expect(selectedRow(page)).toContainText("PAY-2 Operations sweep audit");

      // A refused search keeps local rows and shows no remote ones.
      await page.route(
        (url) => url.pathname === TASKS_SEARCH_PATH && url.searchParams.get("q") === "redesign",
        (route) => route.fulfill({ status: 403, json: { error: "forbidden" } }),
      );
      await search.fill("redesign");
      await expect(palette.locator('[data-kind="task"]', { hasText: "PAY-1" })).toBeVisible();
      await page.waitForTimeout(500);
      await expect(palette.locator('[data-kind="task"]', { hasText: "OPS-" })).toHaveCount(0);

      // A late answer for an older query never shows under the newer one.
      let releaseRotate: (() => void) | undefined;
      await page.route(
        (url) => url.pathname === TASKS_SEARCH_PATH && url.searchParams.get("q") === "rotate",
        async (route) => {
          await new Promise<void>((resolve) => {
            releaseRotate = resolve;
          });
          await route.continue().catch(() => undefined);
        },
      );
      await search.fill("rotate");
      await expect.poll(() => releaseRotate !== undefined).toBe(true);
      await search.fill("audit");
      await expect(palette.locator('[data-kind="task"]', { hasText: "PAY-2" })).toBeVisible();
      releaseRotate?.();
      await page.waitForTimeout(500);
      await expect(palette.getByText("Rotate keys")).toHaveCount(0);

      // Pick the remote Ops row, then lose Ops membership: the row leaves and Enter runs nothing.
      await search.fill("alerts");
      await expect(opsRow).toBeVisible();
      await search.press("ArrowDown");
      await search.press("ArrowUp");
      await expect(selectedRow(page)).toContainText("OPS-1 Checkout alerts");
      const removed = await service.fetch(`/v1/workspaces/${ops.id}/members/${leen.accountId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${mei.sessionToken}` },
      });
      expect(removed.status).toBe(200);
      // The Workspace list refreshes on focus; Ops leaves it and every Ops row goes with it.
      await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
      await expect(opsRow).toHaveCount(0, { timeout: 15_000 });
      await expect(selectedRow(page)).toHaveCount(0);
      const url = page.url();
      await search.press("Enter");
      await expect(palette).toBeVisible();
      expect(page.url()).toBe(url);

      // A new search no longer returns Ops Tasks at all.
      await search.fill("checkout");
      await expect(palette.locator('[data-kind="task"]', { hasText: "PAY-1" })).toBeVisible();
      await page.waitForTimeout(500);
      await expect(palette.locator('[data-kind="task"]', { hasText: "OPS-" })).toHaveCount(0);

      // Enter on a remote row opens that Task even though its Workspace was never opened here.
      await search.fill("release notes");
      const docsRow = palette.locator('[data-kind="task"]', {
        hasText: "DOC-1 Release notes draft",
      });
      await expect(docsRow).toBeVisible();
      await expect(selectedRow(page)).toContainText("DOC-1 Release notes draft");
      await search.press("Enter");
      await expect(palette).toBeHidden();
      await expect(page).toHaveURL(/DOC-1/, { timeout: 15_000 });
      await expect(page.getByText("Release notes draft").first()).toBeVisible({ timeout: 15_000 });
    } finally {
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
