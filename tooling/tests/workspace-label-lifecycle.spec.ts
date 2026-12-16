import { expect, test, type Browser } from "@playwright/test";

import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

test.use({ actionTimeout: 10_000 });

async function verifyLifecycle(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  const mutate = (type: string, payload: unknown) =>
    fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
  try {
    await mutate("taskLabels.create", {
      id: "refund",
      name: "Refund",
      color: "label-green",
      description: "Money going back to a customer, in part or in full.",
    });
    await mutate("taskLabels.create", {
      id: "refunds",
      name: "Refunds",
      color: "label-yellow",
      description: "Money going back to a customer, in part or in full.",
    });
    await mutate("tasks.create", {
      id: "keep-label",
      title: "Refund request",
      labelIds: ["refunds"],
    });
    await mutate("tasks.create", { id: "attach-label", title: "Other request" });
    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).press("Enter");
    const linked = page.getByRole("link", { name: /Refund request/ });
    const other = page.getByRole("link", { name: /Other request/ });
    const picker = page.getByRole("dialog", { name: "Labels", exact: true });
    const settings = page.getByRole("dialog", { name: "Workspace settings: Payments" });
    const archiveButton = settings.getByRole("button", { name: /^Archived/ });
    const activeButton = settings.getByRole("button", { name: /^Active/ });
    const deletedButton = settings.getByRole("button", { name: /^Deleted/ });
    const labelRow = (name = "Refunds") => settings.getByRole("listitem", { name, exact: true });
    const capture = (state: string) =>
      captureProjectDesign(page, platform, "DeskWorkspaceLabels", { state }, undefined, {
        includeTaskToast: true,
      });
    const openPicker = async (task = linked) => {
      await task.focus();
      await page.keyboard.press("l");
      await expect(picker.getByRole("combobox")).toBeFocused();
    };
    const openSettings = async () => {
      await openPicker();
      await picker.getByRole("button", { name: "Manage labels…" }).click();
      await expect(settings).toBeVisible();
    };
    const action = async (label: string, name: string) => {
      await labelRow(label)
        .getByRole("button", { name: `Actions for ${label}` })
        .click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    };
    const closeSettings = () =>
      settings.getByRole("button", { name: "Close Workspace settings" }).click();

    await openSettings();
    await action("Refunds", "Archive");
    await expect(settings.getByRole("status")).toContainText("Refunds archived");
    await expect(settings.getByRole("status")).toContainText("Tasks that have it keep it.");
    await capture("label-archived");
    await archiveButton.click();
    await expect(labelRow()).toBeVisible();
    await capture("archived");
    await settings.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(labelRow()).toHaveCount(0);
    await activeButton.click();
    const captureRestore = Boolean(process.env.SIGO_DESIGN_SHOTS);
    if (captureRestore) {
      // The reference shows the optimistic archive date from November 12.
      await page.context().setOffline(true);
      await page.clock.setFixedTime(new Date(2026, 10, 12, 12));
    }
    await action("Refunds", "Archive");
    await closeSettings();
    await expect(
      page.getByRole("button", { name: "Refunds (archived)", exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Labels", exact: true }).click();
    const filter = page.getByRole("dialog", { name: "Filter by label" });
    await expect(filter.getByText("Archived", { exact: true })).toBeVisible();
    await filter.getByRole("option", { name: /^Refunds, .*archived$/ }).click();
    await expect(other).toBeHidden();
    await filter.getByRole("combobox").press("Escape");
    await page.getByRole("button", { name: "Clear the Labels filter" }).click();

    await openPicker(other);
    await expect(picker.getByRole("option", { name: /^Refunds$/ })).toHaveCount(0);
    const search = picker.getByRole("combobox");
    await search.fill("Refunds");
    const restore = picker.getByRole("option", { name: /^Restore "Refunds" Archived/ });
    await expect(restore).toBeVisible();
    if (captureRestore) {
      await expect(restore).toContainText("Archived Nov 12");
      await captureProjectDesign(picker, platform, "LabelPicker", { state: "restore" });
      await page.clock.setSystemTime(new Date());
      await page.context().setOffline(false);
      await expect(page.locator('[data-slot="workspace-offline-status"]')).toHaveCount(0);
    }
    const similar = picker.getByRole("option", { name: /^Refund Similar name/ });
    await expect(search).toHaveAttribute(
      "aria-activedescendant",
      (await similar.getAttribute("id")) ?? "",
    );
    await search.press("ArrowDown");
    await search.press("Enter");
    await search.press("Escape");
    await expect(page.getByRole("button", { name: "Refunds", exact: true })).toHaveCount(2);
    await page.locator('[data-slot="task-toast"]').getByRole("button", { name: /^Undo/ }).click();
    await expect(page.getByRole("button", { name: "Refunds (archived)", exact: true })).toHaveCount(
      1,
    );
    await openPicker(linked);
    await search.fill("Refunds");
    await restore.click();
    await search.press("Escape");
    const undoRestore = page
      .locator('[data-slot="task-toast"]')
      .getByRole("button", { name: /^Undo/ });
    await undoRestore.click();
    await expect(page.getByRole("button", { name: "Refunds (archived)", exact: true })).toHaveCount(
      1,
    );

    await openPicker(other);
    await search.fill("Refunds");
    await restore.click();
    await search.press("Escape");
    await expect(page.getByRole("button", { name: "Refunds", exact: true })).toHaveCount(2);
    await expect(other).toBeFocused();

    await openSettings();
    await action("Refunds", "Delete");
    await expect(settings.getByRole("status")).toContainText("Refunds deleted");
    await expect(settings.getByRole("status")).toContainText(
      "Removed from 2 Tasks. Restore it within 30 days.",
    );
    await capture("label-deleted");
    await expect
      .poll(async () => {
        const snapshot = await fixture.client.pull({ sinceSeq: 0 });
        return snapshot.mode === "snapshot"
          ? snapshot.collections?.find(({ collection }) => collection === "task_labels")?.items
          : undefined;
      })
      .toContainEqual(expect.objectContaining({ id: "refunds", deletedAt: expect.any(Number) }));
    await mutate("taskLabels.create", { id: "name-taken", name: "Refunds" });
    await expect(labelRow()).toBeVisible();
    await settings.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(settings.getByRole("alert")).toContainText(
      "Another label is named Refunds now. Nothing was changed.",
    );
    await capture("undo-refused");
    await deletedButton.click();
    await expect(labelRow()).toContainText("30 days left");
    await capture("deleted");
    await labelRow().getByRole("button", { name: "Restore", exact: true }).click();
    const name = settings.getByRole("textbox", { name: "New label name" });
    await name.fill("Old refunds");
    await capture("restore-name");
    await settings.getByRole("button", { name: "Restore", exact: true }).last().click();
    await expect(labelRow()).toHaveCount(0);
    await closeSettings();
    await expect(page.getByRole("button", { name: "Old refunds", exact: true })).toHaveCount(2);
  } finally {
    await fixture.dispose();
  }
}

test("archives, deletes, and restores Workspace labels", async ({ browser }) => {
  test.setTimeout(90_000);
  await verifyLifecycle(browser, "web");
});

test("archives, deletes, and restores Workspace labels in Electron @desktop", async ({
  browser,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Set SIGO_TEST_DESKTOP=1 for desktop E2E.");
  test.setTimeout(120_000);
  await verifyLifecycle(browser, "desktop");
});

test("reports a deleted label add after offline replay", async ({ browser }) => {
  test.setTimeout(90_000);
  const fixture = await startProjectAcceptance(browser, "web");
  try {
    const { client, workspace, member, environment } = fixture;
    await client.mutate({
      type: "taskLabels.create",
      mutationId: crypto.randomUUID(),
      payload: { id: "triage", name: "Triage" },
    });
    await client.mutate({
      type: "tasks.create",
      mutationId: crypto.randomUUID(),
      payload: { id: "offline-task", title: "Fix Safari pay click" },
    });
    const page = await fixture.openOwner();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const task = page.getByRole("link", { name: /Fix Safari pay click/ });
    const picker = page.getByRole("dialog", { name: "Labels", exact: true });
    const notice = page.locator('[data-slot="task-toast"]');
    async function queueDeletedAdd() {
      await page.context().setOffline(true);
      await expect(page.locator('[data-slot="workspace-offline-status"]')).toBeVisible();
      await picker.getByRole("option", { name: "Triage", exact: true }).click();
      await picker.getByRole("combobox").press("Escape");
      const memberClient = createWorkspaceHttpClient({
        workspaceId: workspace.id,
        serviceOrigin: environment.service,
        getToken: () => member.sessionToken,
      });
      await memberClient.mutate({
        type: "taskLabels.delete",
        mutationId: crypto.randomUUID(),
        payload: { id: "triage" },
      });
      await page.context().setOffline(false);
      await expect(notice).toContainText("Triage was not added to PAY-1");
      await expect(notice).toContainText("Mei deleted it. Your other changes were saved.");
      await expect(page.getByRole("button", { name: "Triage", exact: true })).toHaveCount(0);
    }

    await task.focus();
    await page.keyboard.press("l");
    await expect(picker).toBeVisible();
    await queueDeletedAdd();
    await captureProjectDesign(
      page,
      "web",
      "DeskTaskList",
      { state: "label-not-added", tab: "tasks" },
      ["wide", "narrow"],
      { includeTaskToast: true },
    );
    await notice.getByRole("button", { name: "Dismiss notice" }).click();
    await client.mutate({
      type: "taskLabels.restore",
      mutationId: crypto.randomUUID(),
      payload: { id: "triage" },
    });
    await task.click();
    await page.getByRole("button", { name: "Change labels", exact: true }).click();
    await queueDeletedAdd();
    await captureProjectDesign(
      page,
      "web",
      "DeskTaskDetail",
      { state: "label-not-added" },
      ["wide", "narrow"],
      { includeTaskToast: true },
    );
  } finally {
    await fixture.dispose();
  }
});
