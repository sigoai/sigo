import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { startProjectAcceptance } from "./project-acceptance-fixture.ts";

test.use({ actionTimeout: 10_000 });

function labelPicker(page: Page) {
  return page.getByRole("dialog", { name: "Labels", exact: true });
}

function labelSearch(page: Page) {
  return labelPicker(page).getByRole("combobox");
}

function taskRow(page: Page, title: string) {
  return page.locator('[data-slot="task-row"]').filter({
    has: page.getByRole("link", { name: new RegExp(title) }),
  });
}

async function openPicker(page: Page, title: string) {
  await taskRow(page, title).getByRole("link").focus();
  await page.keyboard.press("l");
  await expect(labelSearch(page)).toBeFocused();
}

async function selectLabel(page: Page, name: string, create = false) {
  await labelSearch(page).fill(name);
  await expect(
    labelPicker(page).getByRole("option", {
      name: create ? `Create "${name}"` : name,
      exact: true,
    }),
  ).toBeVisible();
  await labelSearch(page).press("Enter");
  await labelSearch(page).press("Escape");
}

function labelChip(page: Page, title: string, name: string) {
  return taskRow(page, title).getByRole("button", { name, exact: true });
}

function offlineStatus(page: Page) {
  return page.locator('[data-slot="workspace-offline-status"]');
}

test("two offline members converge label creation, merge, deletion, and assignments with a Guest", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser, "web");
  try {
    const mutate = (type: string, payload: Record<string, unknown>) =>
      fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
    for (const [id, name] of [
      ["formerly", "Formerly"],
      ["replacement", "Replacement"],
      ["obsolete", "Obsolete"],
    ]) {
      await mutate("taskLabels.create", { id, name });
    }
    for (const [id, title] of [
      ["checkout", "Review checkout"],
      ["billing", "Review billing"],
      ["shipping", "Review shipping"],
    ]) {
      await mutate("tasks.create", { id, title });
    }
    const owner = await fixture.openOwner();
    const member = await fixture.openMember();
    const guest = await fixture.openGuest();
    const replicas = [owner, member, guest];
    for (const page of replicas) {
      await page.getByRole("tab", { name: "Tasks", exact: true }).click();
      await expect(taskRow(page, "Review checkout")).toBeVisible();
    }

    // Both editors enqueue changes on their independently hydrated replicas.
    for (const page of [owner, member]) {
      await page.context().setOffline(true);
      await expect(offlineStatus(page)).toBeVisible();
    }
    await openPicker(owner, "Review checkout");
    await selectLabel(owner, "结算 Pay", true);
    await openPicker(member, "Review billing");
    await selectLabel(member, "结算 ＰＡＹ", true);
    await expect(labelChip(owner, "Review checkout", "结算 Pay")).toBeVisible();
    await expect(labelChip(member, "Review billing", "结算 ＰＡＹ")).toBeVisible();
    await expect(taskRow(guest, "Review checkout").getByText("结算 Pay")).toHaveCount(0);

    await openPicker(owner, "Review checkout");
    await labelPicker(owner).getByRole("button", { name: "Manage labels…" }).click();
    const settings = owner.getByRole("dialog", { name: "Workspace settings: Payments" });
    const action = async (label: string, item: string) => {
      await settings.getByRole("button", { name: `Actions for ${label}` }).click();
      await owner.getByRole("menuitem", { name: item, exact: true }).click();
    };
    await action("Formerly", "Merge into…");
    const merge = owner.getByRole("dialog", { name: "Merge Formerly into" });
    await merge.getByRole("combobox").fill("Replacement");
    await merge.getByRole("option", { name: "Replacement", exact: true }).click();
    await expect(settings.getByRole("listitem", { name: "Formerly", exact: true })).toHaveCount(0);
    await action("Obsolete", "Delete");
    await expect(settings.getByRole("listitem", { name: "Obsolete", exact: true })).toHaveCount(0);

    await openPicker(member, "Review shipping");
    await selectLabel(member, "Formerly");
    await openPicker(member, "Review shipping");
    await selectLabel(member, "Obsolete");
    await expect(labelChip(member, "Review shipping", "Formerly")).toBeVisible();
    await expect(labelChip(member, "Review shipping", "Obsolete")).toBeVisible();
    await expect(offlineStatus(owner)).toContainText("3 changes pending");
    await expect(offlineStatus(member)).toContainText("3 changes pending");

    // A reconnect order models accepted lifecycle changes arriving before queued assignments.
    await owner.context().setOffline(false);
    await expect(offlineStatus(owner)).toHaveCount(0);
    await member.context().setOffline(false);
    await expect(offlineStatus(member)).toHaveCount(0);
    await expect(member.locator('[data-slot="task-toast"]')).toContainText(
      "Obsolete was not added",
    );
    await settings.getByRole("button", { name: "Close Workspace settings" }).click();
    for (const page of replicas) {
      await expect(
        taskRow(page, "Review checkout").getByText("结算 Pay", { exact: true }),
      ).toHaveCount(1);
      await expect(
        taskRow(page, "Review billing").getByText("结算 Pay", { exact: true }),
      ).toHaveCount(1);
      await expect(
        taskRow(page, "Review shipping").getByText("Replacement", { exact: true }),
      ).toHaveCount(1);
      await expect(taskRow(page, "Review shipping").getByText(/Formerly|Obsolete/)).toHaveCount(0);
    }

    // The Guest can apply the same filter without exposing any mutation controls.
    const filter = guest.getByRole("button", { name: "Labels", exact: true });
    await filter.press("Enter");
    const field = guest.getByRole("combobox", { name: "Filter by label" });
    await field.fill("结算 ｐａｙ");
    const option = guest.getByRole("option", { name: "结算 Pay, 2 open Tasks" });
    await expect(option).toHaveCount(1);
    await field.press("Enter");
    await field.press("Escape");
    await expect(taskRow(guest, "Review shipping")).toHaveCount(0);
    await expect(guest.getByRole("button", { name: "New Task", exact: true })).toHaveCount(0);
    await expect(taskRow(guest, "Review checkout").getByRole("button")).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});

const axeSource = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8",
);
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function checkLabelAccessibility(surface: Locator, name: string) {
  const violations = await surface.evaluate(async (node, tags) => {
    const { axe } = window as unknown as {
      axe: {
        run(
          context: Element,
          options: { runOnly: { type: "tag"; values: string[] } },
        ): Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }>;
      };
    };
    const result = await axe.run(node, { runOnly: { type: "tag", values: tags } });
    return result.violations.map(({ id, nodes }) => ({
      id,
      targets: nodes.map(({ target }) => target),
    }));
  }, WCAG_TAGS);
  expect.soft(violations, name + " axe violations").toEqual([]);
}

for (const platform of ["web", "desktop"] as const) {
  test(`uses label surfaces by keyboard and preserves Chinese composition${platform === "desktop" ? " @desktop" : ""}`, async ({
    browser,
  }) => {
    test.skip(
      platform === "desktop" && process.env.SIGO_TEST_DESKTOP !== "1",
      "Requires Electron.",
    );
    test.setTimeout(120_000);
    const fixture = await startProjectAcceptance(browser, platform);
    try {
      const mutate = (type: string, payload: Record<string, unknown>) =>
        fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
      await mutate("taskLabelGroups.edit", {
        kind: "create",
        id: "review",
        name: "Review type",
        selection: "many",
      });
      await mutate("taskLabels.create", {
        id: "reviews",
        name: "待审核",
        color: "label-blue",
        groupId: "review",
      });
      await mutate("taskLabels.create", { id: "old", name: "Old review" });
      await mutate("taskLabels.archive", { id: "old" });
      await mutate("tasks.create", { id: "first", title: "Review checkout" });
      await mutate("tasks.create", { id: "second", title: "Review billing" });
      const page = await fixture.openMember();
      await page.getByRole("tab", { name: "Tasks", exact: true }).press("Enter");
      // Evaluate in Playwright so the live app keeps its normal script policy.
      await page.evaluate(axeSource + "\n;void 0");
      await openPicker(page, "Review checkout");
      const input = labelSearch(page);
      await input.dispatchEvent("compositionstart");
      await input.fill("结");
      await input.press("Enter");
      await expect(labelPicker(page).getByRole("option", { name: 'Create "结"' })).toBeVisible();
      await input.fill("结算 Pay");
      await input.dispatchEvent("compositionend", { data: "结算 Pay" });
      await input.press("Enter");
      await expect(
        labelPicker(page).getByRole("option", { name: "结算 Pay", exact: true }),
      ).toHaveAttribute("aria-selected", "true");
      await checkLabelAccessibility(labelPicker(page), "Task label picker");
      await input.press("Escape");
      await expect(labelPicker(page)).toHaveCount(0);

      const filterTrigger = page.getByRole("button", { name: "Labels", exact: true });
      await filterTrigger.focus();
      await expect(filterTrigger).toBeFocused();
      await page.keyboard.press("Space");
      const filter = page.getByRole("dialog", { name: "Filter by label" });
      const filterField = filter.getByRole("combobox");
      await expect(filterField).toBeFocused();
      await checkLabelAccessibility(filter, "Label filter with groups and archives");
      await filterField.fill("结算 ＰＡＹ");
      await filterField.press("Enter");
      await expect(taskRow(page, "Review billing")).toHaveCount(0);
      await checkLabelAccessibility(filter, "Label filter");
      await filterField.press("Escape");
      await page.getByRole("button", { name: "Clear the Labels filter" }).press("Enter");

      for (const title of ["Review checkout", "Review billing"]) {
        await taskRow(page, title).getByRole("link").press("x");
      }
      const bulk = page.getByRole("toolbar", { name: "Selected Tasks" });
      await expect(bulk).toBeVisible();
      await page.keyboard.press("l");
      const selection = page.getByRole("dialog", { name: /Labels/ });
      const bulkField = selection.getByRole("combobox");
      await bulkField.fill("待审");
      await bulkField.press("Enter");
      await expect(
        selection.getByRole("option", { name: /待审核.*on 2 of 2 Tasks/ }),
      ).toHaveAttribute("aria-checked", "true");
      await checkLabelAccessibility(selection, "Bulk label picker");
      await bulkField.press("Escape");
      await expect(selection).toHaveCount(0);
      await expect(labelChip(page, "Review billing", "待审核")).toBeVisible();
      await bulk.getByRole("button", { name: "Clear selection" }).press("Enter");
      await expect(bulk).toHaveCount(0);

      await openPicker(page, "Review checkout");
      await labelPicker(page).getByRole("button", { name: "Manage labels…" }).press("Enter");
      const settings = page.getByRole("dialog", { name: "Workspace settings: Payments" });
      await settings.getByRole("searchbox", { name: "Filter labels" }).fill("结算 ｐａｙ");
      await expect(settings.getByRole("listitem", { name: "结算 Pay", exact: true })).toHaveCount(
        1,
      );
      await checkLabelAccessibility(settings, "Workspace Labels settings");
      await settings.getByRole("button", { name: "Close Workspace settings" }).press("Enter");

      await page.getByRole("button", { name: "Display" }).press("Enter");
      const labelMode = page.getByRole("menuitemradio", { name: "Label", exact: true });
      await labelMode.press("Enter");
      await expect(labelMode).toHaveCount(0);
      const kanban = page.getByRole("radio", { name: "Kanban" });
      await kanban.press("Space");
      const board = page.getByRole("region", { name: "Task Kanban" });
      const column = board.getByRole("region", { name: "结算 Pay", exact: true });
      await expect(column).toBeVisible({ timeout: 10_000 });
      await checkLabelAccessibility(board, "Label Kanban");
      await column
        .getByRole("button", { name: "Move Review checkout to another label column" })
        .press("Enter");
      await page.getByRole("menuitem", { name: "Move to…", exact: true }).press("ArrowRight");
      await page
        .getByRole("menu", { name: "Move to" })
        .getByRole("menuitem", { name: "No labels", exact: true })
        .press("Enter");
      await expect(column.getByText("Review checkout")).toHaveCount(0);
      await expect(
        board.getByRole("region", { name: "待审核", exact: true }).getByText("Review checkout"),
      ).toBeVisible();
    } finally {
      await fixture.dispose();
    }
  });
}
