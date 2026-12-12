import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  CREATE_PROJECT_MUTATION,
  workspaceSchema,
} from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLocalEnvironment } from "./local-environment.ts";

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
});

test("Task membership, filters, and creation in a Project", async ({ page }) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-task-projects-");
  const core = await startCore(join(root, "core"), "workspace-task-projects");
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  let service: Awaited<ReturnType<typeof startLocalService>>["service"] | undefined;
  try {
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    ({ service } = await startLocalService({ webOrigin: local.origin }));
    const owner = await createTestAccount(await service.d1(), { name: "Leen" });
    const response = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
    });
    expect(response.status).toBe(201);
    const workspace = workspaceSchema.parse(await response.json());
    const client = createWorkspaceHttpClient({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => Promise.resolve(owner.sessionToken),
    });
    const paymentsId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
    const payoutsId = "770a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
    await client.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_PROJECT_MUTATION,
      payload: {
        id: paymentsId,
        name: "Payments v2",
        status: "planned",
        icon: "card",
        color: "tile-3",
      },
    });
    await client.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_PROJECT_MUTATION,
      payload: { id: payoutsId, name: "Instant payouts", status: "paused", icon: "bolt" },
    });
    const rootTaskId = crypto.randomUUID();
    for (const payload of [
      { id: rootTaskId, title: "Fix Safari pay click" },
      { id: crypto.randomUUID(), title: "Check fees", parentTaskId: rootTaskId },
      { id: crypto.randomUUID(), title: "Reconcile failed payouts", projectId: payoutsId },
      { id: crypto.randomUUID(), title: "Update pricing copy" },
    ]) {
      await client.mutate({ mutationId: crypto.randomUUID(), type: CREATE_TASK_MUTATION, payload });
    }

    const url = new URL(local.href);
    url.searchParams.set("service", service.origin.origin);
    url.searchParams.set("workspaces", workspace.id);
    const platform = "web";
    const theme = "light";
    await page.emulateMedia({ colorScheme: theme });
    await local.signIn(page);
    await signInAs(page, service, owner.sessionToken);
    await page.goto(url.href);
    const taskLink = (title: string) => page.getByRole("link", { name: new RegExp(title) });

    await taskLink("Fix Safari pay click").click();
    await page.getByRole("button", { name: "More actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Move to Project" }).hover();
    await page.getByRole("menuitemradio", { name: "Payments v2" }).click();
    const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb" });
    await expect(breadcrumb).toContainText(/Payments v2\s*\/\s*PAY-1/);
    await expect(page.getByRole("button", { name: "Project: Payments v2" })).toBeVisible();
    await page.getByRole("button", { name: "Status: Planned" }).click();
    await page.getByRole("menuitem", { name: "In progress" }).click();
    await expect(page.getByRole("button", { name: "Status: In progress" })).toBeVisible();
    await recordDesignShot(page, {
      board: "DeskTaskDetail",
      state: { platform, state: "project", width: "wide" },
      theme,
    });
    await page.getByRole("button", { name: "More actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Move to Project" }).hover();
    await expect(page.getByRole("menuitemradio", { name: "Payments v2" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await recordDesignShot(page, {
      board: "DeskTaskDetail",
      state: { platform, state: "project-menu", width: "wide" },
      theme,
    });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");

    await page.goto(url.href);
    await taskLink("Check fees").click();
    const properties = page.getByRole("complementary", { name: "Properties" });
    await expect(properties).toContainText("Follows PAY-1");
    await expect(properties).toContainText("Payments v2");
    await expect(properties.getByRole("button", { name: /^Project/ })).toHaveCount(0);
    await recordDesignShot(page, {
      board: "DeskTaskDetail",
      state: { platform, state: "sub-task", width: "wide" },
      theme,
    });

    await breadcrumb.getByRole("button", { name: "Payments v2", exact: true }).click();
    await expect(page.getByRole("button", { name: "Status: In progress" })).toBeVisible();
    await page.getByRole("tab", { name: /^Tasks \d/ }).click();
    await expect(taskLink("Fix Safari pay click")).toBeVisible();
    await expect(taskLink("Check fees")).toBeVisible();
    await expect(taskLink("Reconcile failed payouts")).toHaveCount(0);
    await recordDesignShot(page, {
      board: "DeskProjectDetail",
      state: { platform, state: "tasks", width: "wide" },
      theme,
    });
    await page.setViewportSize({ width: 1100, height: 900 });
    await recordDesignShot(page, {
      board: "DeskProjectDetail",
      state: { platform, state: "tasks", width: "narrow" },
      theme,
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("radio", { name: "Kanban" }).click();
    await expect(page.getByRole("region", { name: "In progress", exact: true })).toContainText(
      "Fix Safari pay click",
    );
    await page.getByRole("radio", { name: "List" }).click();

    await page.getByRole("button", { name: "New Task", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "New Task" });
    await expect(dialog.getByRole("button", { name: "Project: Payments v2" })).toBeVisible();
    await dialog.getByRole("textbox", { name: "Title" }).fill("Retry ledger posts");
    await dialog.getByRole("button", { name: /Create Task/ }).click();
    await expect(taskLink("Retry ledger posts")).toBeVisible();

    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const filters = page.getByRole("toolbar", { name: "Filters" });
    await filters.getByRole("button", { name: "Project", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Payments v2" }).click();
    await expect(taskLink("Fix Safari pay click")).toBeVisible();
    await expect(taskLink("Update pricing copy")).toHaveCount(0);
    await recordDesignShot(page, {
      board: "DeskTaskList",
      state: { platform, tab: "tasks", state: "project-filter" },
      theme,
    });

    await page.getByRole("button", { name: "New Task", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Project: Payments v2" })).toBeVisible();
    await recordDesignShot(page, {
      board: "DeskNewTask",
      state: { platform, state: "project" },
      theme,
    });
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await filters.getByRole("button", { name: "Clear", exact: true }).click();
    await filters.getByRole("button", { name: "Display" }).click();
    await page.getByRole("menuitemradio", { name: "Project", exact: true }).click();
    await expect(page.getByRole("heading", { name: /^Payments v2 / })).toBeVisible();
    await expect(page.getByRole("heading", { name: /^Instant payouts / })).toBeVisible();
    await expect(page.getByRole("heading", { name: /^No Project / })).toBeVisible();
    await filters.getByRole("button", { name: "Display" }).click();
    await recordDesignShot(page, {
      board: "DeskTaskList",
      state: { platform, tab: "tasks", state: "project-group" },
      theme,
    });
  } finally {
    await service?.dispose();
    await local?.dispose();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
