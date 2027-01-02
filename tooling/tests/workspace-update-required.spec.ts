import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { cleanUp, evidenceDir, startCore } from "./core-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";
import { pageUrl } from "./page-url.ts";

// A browser page of a version that the Service refuses (ADR-0090, decision 0228): the Service itself
// answers, and `Reload` brings the version that it accepts.

/** Offers the contract version of another release until the page is loaded without the mark. */
async function actAsOldVersion(page: Page) {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("test-old-version") === null) return;
    const Socket = window.WebSocket;
    window.WebSocket = class extends Socket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(
          url,
          [protocols ?? []]
            .flat()
            .map((name) => name.replace(/^(sigo-workspace-sync\.v)\d+$/, "$1999")),
        );
      }
    };
  });
}

test("a page that the Service refuses offers Reload, with and without Tasks on this device", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-update-required-");
  const stops: (() => unknown)[] = [() => rmSync(root, { recursive: true, force: true })];
  try {
    const core = await startCore(join(root, "core"), "update-required");
    stops.unshift(() => core.stop());
    const localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    stops.unshift(() => localEnv.dispose());
    const { service } = await startLocalService({ webOrigin: localEnv.origin });
    stops.unshift(() => service.dispose());
    const owner = await createTestAccount(await service.d1(), {
      name: "Leen",
      email: "leen@example.com",
    });
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    expect(created.status).toBe(201);
    const workspace = (await created.json()) as { id: string; address: string };

    await actAsOldVersion(page);
    await localEnv.signIn(page);
    await signInAs(page, service, owner.sessionToken);
    const markOld = () => page.evaluate(() => sessionStorage.setItem("test-old-version", "1"));
    const markNew = () => page.evaluate(() => sessionStorage.removeItem("test-old-version"));
    const status = page.locator('[data-slot="workspace-offline-status"]');
    const reload = page.getByRole("button", { name: "Reload" });
    const newTask = page.getByRole("button", { name: "New Task" });
    // The first page is another version from the start.
    await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });
    await markOld();
    await page.goto(
      pageUrl(localEnv.href, service, { kind: "tasks", address: workspace.address }),
      { waitUntil: "domcontentloaded" },
    );

    // Nothing of the Workspace is on this device yet.
    await expect(page.getByRole("heading", { name: "Update Sigo to open Payments" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(status).toHaveText("Update required");
    await expect(newTask).toHaveCount(0);
    const evidence = evidenceDir("SIGO-1098");
    await page.screenshot({ path: join(evidence, "web-update-required-empty.png") });
    await markNew();
    await reload.last().click();
    await expect(page.getByRole("heading", { name: "What needs to be done?" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(status).toHaveCount(0);

    await page.keyboard.press("c");
    const dialog = page.getByRole("dialog", { name: "New Task" });
    await dialog.getByRole("textbox", { name: "Title" }).fill("Fix Safari pay click");
    await page.keyboard.press("ControlOrMeta+Enter");
    const task = page.locator('[data-slot="task-row"]', { hasText: "Fix Safari pay click" });
    await expect(task).toBeVisible();
    await expect(status).toHaveCount(0);

    // The Task stays readable, and nothing can be written.
    await markOld();
    await page.reload();
    await expect(status).toHaveText("Update required", { timeout: 15_000 });
    await expect(task).toBeVisible();
    await expect(newTask).toHaveCount(0);
    await expect(reload).toHaveCount(1);
    await page.screenshot({ path: join(evidence, "web-update-required-tasks.png") });
    await markNew();
    await reload.click();
    await expect(task).toBeVisible({ timeout: 15_000 });
    await expect(newTask).toBeVisible();
    await expect(status).toHaveCount(0);
  } finally {
    await cleanUp(...stops);
  }
});
