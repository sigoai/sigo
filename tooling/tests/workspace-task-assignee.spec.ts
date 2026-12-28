import { expect, test } from "@playwright/test";

import { migratedView } from "../../apps/server/test/task-assignee-fixture.ts";
import {
  CREATE_TASK_MUTATION,
  CREATE_TASK_VIEW_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { startProjectAcceptance } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";
import { openTaskFilter, taskViewTab } from "./task-toolbar.ts";
import { workspacePageRow } from "./web-shell-page.ts";

test("Assign, unassign, open a migrated View and see a member leave", async ({ browser }) => {
  test.setTimeout(90_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const view = await migratedView(fixture.owner.accountId);
    await fixture.client.mutate({
      type: CREATE_TASK_VIEW_MUTATION,
      mutationId: crypto.randomUUID(),
      payload: {
        id: view.id,
        name: view.name,
        visibility: view.visibility,
        definition: view.definition,
        sortKey: view.sortKey,
      },
    });
    for (const title of ["Check Safari", "Test refunds"]) {
      await fixture.client.mutate({
        type: CREATE_TASK_MUTATION,
        mutationId: crypto.randomUUID(),
        payload: { id: crypto.randomUUID(), title },
      });
    }
    const guest = await fixture.openGuest();
    const page = await fixture.openOwner();
    await workspacePageRow(page, "Tasks").click();
    const row = page.locator('[data-slot="task-row"]', { hasText: "Check Safari" });
    const picker = page.getByRole("dialog", { name: "Assignee", exact: true });
    const shot = (state: string) =>
      captureProjectDesign(picker, "web", "AssigneePicker", { state }, undefined, {
        includeTaskToast: true,
      });
    const listShot = (state: string) =>
      captureProjectDesign(page, "web", "DeskTaskList", { state }, undefined, {
        includeTaskToast: true,
      });
    await row.hover();
    await page.keyboard.press("a");
    await expect(picker.getByRole("combobox")).toBeFocused();
    await expect(picker.getByRole("option", { name: /Guest observer/ })).toHaveCount(0);
    await shot("unassigned");
    await picker.getByRole("option", { name: "Assign to me", exact: true }).click();
    await expect(row.getByRole("button", { name: "Assignee: Leen" })).toBeVisible();
    await taskViewTab(page, "My tasks").click();
    await expect(row).toBeVisible();
    await expect(page.getByText("Test refunds")).toHaveCount(0);
    await taskViewTab(page, "My queue").click();
    await expect(row).toBeVisible();
    await expect(page.getByText("Test refunds")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Assignee Me" })).toBeVisible();
    await expect(page.getByRole("heading", { name: /You\s*1/ })).toBeVisible();
    await taskViewTab(page, "All tasks").click();
    await openTaskFilter(page, "Assignee");
    const filter = page.getByRole("dialog", { name: "Filter by Assignee" });
    await filter.getByRole("option", { name: "Me", exact: true }).click();
    await filter.getByRole("option", { name: "Unassigned" }).click();
    await captureProjectDesign(filter, "web", "AssigneePicker", { state: "filter" }, undefined, {
      includeTaskToast: true,
    });
    await listShot("assignee-filter");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Clear the Assignee filter" }).click();
    await row.getByRole("button", { name: "Assignee: Leen" }).click();
    await shot("me");
    await listShot("assignee-picker");
    await picker.getByRole("option", { name: "Unassign" }).click();
    await expect(row.getByRole("button", { name: "Unassigned" })).toBeVisible();
    await row.getByRole("link", { name: /Check Safari/ }).click();
    const properties = page.getByRole("complementary", { name: "Properties" });
    await properties.getByRole("button", { name: "Assignee: Unassigned" }).click();
    const search = picker.getByRole("combobox");
    await search.fill("Guest observer");
    await expect(picker.getByRole("status")).toContainText("Guests cannot be assigned.");
    await shot("guest-match");
    await search.fill("Zoe");
    await shot("no-match");
    await search.fill("me");
    await shot("search");
    await picker.getByRole("option", { name: "Assign to Mei" }).click();
    await expect(properties.getByRole("button", { name: "Assignee: Mei" })).toBeVisible();
    await page.keyboard.press("a");
    await shot("other");
    await captureProjectDesign(
      page,
      "web",
      "DeskTaskDetail",
      { state: "assignee-picker" },
      ["wide"],
      { includeTaskToast: true },
    );
    await page.keyboard.press("Escape");
    await workspacePageRow(guest, "Tasks").click();
    await guest.getByRole("link", { name: /Check Safari/ }).click();
    const guestProperties = guest.getByRole("complementary", { name: "Properties" });
    await expect(guestProperties).toContainText("Mei");
    await expect(guestProperties.getByRole("button", { name: /Assignee/ })).toHaveCount(0);
    const removed = await fixture.service.fetch(
      `/v1/workspaces/${fixture.workspace.id}/members/${fixture.member.accountId}`,
      { method: "DELETE", headers: { Authorization: `Bearer ${fixture.owner.sessionToken}` } },
    );
    expect(removed.status).toBe(200);
    await expect(properties.getByRole("button", { name: "Assignee: Unassigned" })).toBeVisible();
    const activity = page.getByRole("region", { name: "Activity" });
    await expect(activity).toContainText("left the Workspace, so the Task is unassigned");
    await expect(activity).toContainText("Former member");
    await expect(activity).toContainText("assigned it to Mei");
    await page.keyboard.press("a");
    await expect(picker.getByRole("option", { name: "Assign to Mei" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await activity.getByRole("button", { name: /Show .* earlier events/ }).click();
    await expect(activity).toContainText("unassigned Leen");
    await expect(activity).toContainText("You assigned it to yourself");
    await captureProjectDesign(activity, "web", "TaskActivity", { state: "assignments" });
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "unassigned" }, ["wide"]);
    await page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("button", { name: "Payments" })
      .click();
    const checkboxes = page.locator('[data-slot="task-row"]').getByRole("checkbox");
    await checkboxes.first().click();
    await checkboxes.last().click();
    await page.keyboard.press("a");
    const bulk = page.getByRole("dialog", { name: "Assign 2 Tasks" });
    await expect(bulk).toBeVisible();
    await captureProjectDesign(bulk, "web", "AssigneePicker", { state: "several" });
    await listShot("bulk-assign");
    await page.keyboard.press("Escape");
  } finally {
    await fixture.dispose();
  }
});
