import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

import {
  CREATE_MANY_TASKS_MUTATION,
  CREATE_TASK_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

test.use({ actionTimeout: 10_000 });

function statusRow(settings: Locator, name: string): Locator {
  return settings.getByRole("listitem", {
    name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")},`),
  });
}

async function seedBoardFixture(fixture: Awaited<ReturnType<typeof startProjectAcceptance>>) {
  const mutate = (type: string, payload: unknown) =>
    fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
  const descriptions: Record<string, string> = {
    status_backlog: "Worth doing some day. Nobody has planned it yet.",
    status_planned: "Agreed to do, but not picked for this week.",
    status_in_progress: "Someone or a Bot is working on it.",
    status_in_review: "A delivery waits for its reviewer.",
    status_changes_requested: "The reviewer asked for changes. The owner picks it up again.",
    status_accepted: "The work is done and accepted, by review or by hand.",
    status_duplicate: "The same work as another Task. Link to it.",
  };
  for (const [id, description] of Object.entries(descriptions)) {
    await mutate("taskStatuses.update", { id, description });
  }
  await mutate("taskStatuses.create", {
    id: "status_next_up",
    name: "Next up",
    description: "Picked for this week. Start these first.",
    category: "unstarted",
    position: 1,
    color: "label-teal",
  });
  await mutate("taskStatuses.create", {
    id: "status_staging",
    name: "Staging",
    description: "Merged after review and on staging. Check it there before the release.",
    category: "started",
    position: 3,
    color: "label-violet",
  });
  const counts: ReadonlyArray<readonly [string, number, string]> = [
    ["status_backlog", 2, "Backlog task"],
    ["status_planned", 2, "Planned task"],
    ["status_next_up", 2, "Next up task"],
    ["status_in_progress", 2, "In progress task"],
    ["status_in_review", 2, "In review task"],
    ["status_changes_requested", 1, "Change request task"],
    ["status_staging", 4, "Staging task"],
    ["status_accepted", 12, "Accepted task"],
    ["status_canceled", 3, "Canceled task"],
    ["status_duplicate", 1, "Duplicate task"],
  ];
  const reviewTitles = ["Fix Safari pay click", "Review checkout copy"];
  const tasks: Array<{ id: string; title: string; statusId: string }> = [];
  let index = 0;
  for (const [statusId, count, title] of counts) {
    for (let n = 1; n <= count; n += 1) {
      index += 1;
      tasks.push({
        id: `seed-${String(index)}`,
        title:
          statusId === "status_in_review"
            ? (reviewTitles[n - 1] ?? title)
            : `${title} ${String(n)}`,
        statusId,
      });
    }
  }
  await mutate(CREATE_MANY_TASKS_MUTATION, { tasks });
}

async function openStatusesPage(page: Page): Promise<Locator> {
  const url = new URL(page.url());
  url.searchParams.set("workspaceSettings", "general");
  await page.goto(url.href);
  const settings = page.getByRole("dialog", { name: "Workspace settings: Payments" });
  await expect(settings).toBeVisible();
  await settings.getByRole("link", { name: "Statuses" }).click();
  await expect(settings.getByRole("heading", { name: "Statuses" })).toBeVisible();
  return settings;
}

async function verifyStatusDelete(browser: Browser, platform: ProjectPlatform) {
  test.setTimeout(180_000);
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    await seedBoardFixture(fixture);
    const member = await fixture.openMember();
    const settings = await openStatusesPage(member);
    const notice = settings.locator('[data-slot="workspace-status-notice"]');
    const capture = (state: string) =>
      captureProjectDesign(member, platform, "DeskWorkspaceStatuses", { state });

    // Last Completed status: Delete… is disabled with the reason under the menu and as its tooltip.
    await statusRow(settings, "Accepted")
      .getByRole("button", { name: "Actions for Accepted" })
      .click();
    const blockedItem = member.getByRole("menuitem", { name: "Delete…" });
    const blockedReason = "Accepted is the only Completed status. Add another before deleting it.";
    await expect(blockedItem).toHaveAttribute("aria-disabled", "true");
    await expect(blockedItem).toHaveAttribute("title", blockedReason);
    const blockedNote = member.getByText(blockedReason);
    await expect(blockedNote).toBeVisible();
    await expect(blockedItem).toHaveAttribute(
      "aria-describedby",
      (await blockedNote.getAttribute("id")) ?? "",
    );
    await capture("menu-blocked");
    await member.keyboard.press("Escape");
    await expect(blockedItem).toHaveCount(0);

    // Role-restricted delete picker: only Started statuses, with the why line and outcome.
    await statusRow(settings, "In review")
      .getByRole("button", { name: "Actions for In review" })
      .click();
    await member.getByRole("menuitem", { name: "Delete…" }).click();
    const rolePicker = member.getByRole("dialog", { name: "Move In review Tasks to" });
    await expect(rolePicker).toBeVisible();
    const roleField = rolePicker.getByRole("combobox", { name: "Move 2 Tasks to…" });
    await expect(roleField).toBeFocused();
    await expect(rolePicker.getByRole("option", { name: "In progress" })).toBeVisible();
    await expect(rolePicker.getByRole("option", { name: "Changes requested" })).toBeVisible();
    await expect(rolePicker.getByRole("option", { name: "Staging" })).toBeVisible();
    await expect(rolePicker.getByRole("option", { name: /Planned|Next up|Accepted/ })).toHaveCount(
      0,
    );
    await expect(
      rolePicker.getByText("It holds Review requests, so it can only go to a Started status."),
    ).toBeVisible();
    await roleField.press("ArrowDown");
    await roleField.press("ArrowDown");
    await expect(rolePicker.getByText("2 Tasks in In review will show Staging.")).toBeVisible();
    await capture("delete-role");
    await roleField.press("Escape");
    await expect(rolePicker).toHaveCount(0);

    // Member deletes Staging into In review; a second page observes the result on the Tasks list and Kanban.
    const owner = await fixture.openOwner();
    await owner.getByRole("tab", { name: "Tasks", exact: true }).click();
    const ownerList = owner.getByRole("region", { name: "Task groups" });
    await expect(ownerList.getByRole("link", { name: /Staging task 1/ })).toBeVisible();

    await statusRow(settings, "Staging")
      .getByRole("button", { name: "Actions for Staging" })
      .click();
    await member.getByRole("menuitem", { name: "Delete…" }).click();
    const stagingPicker = member.getByRole("dialog", { name: "Move Staging Tasks to" });
    await expect(stagingPicker).toBeVisible();
    const stagingField = stagingPicker.getByRole("combobox", { name: "Move 4 Tasks to…" });
    await expect(stagingField).toBeFocused();
    for (let press = 0; press < 4; press += 1) await stagingField.press("ArrowDown");
    await expect(stagingPicker.getByText("4 Tasks in Staging will show In review.")).toBeVisible();
    await capture("delete");
    await stagingPicker.getByRole("option", { name: "In review" }).click();
    await expect(stagingPicker).toHaveCount(0);
    await expect(statusRow(settings, "Staging")).toHaveCount(0);
    await expect(notice).toContainText("Staging deleted");
    await expect(notice).toContainText("4 Tasks now show In review.");
    await expect(
      statusRow(settings, "In review").getByRole("link", { name: /6 Tasks in In review/ }),
    ).toBeVisible();
    await capture("deleted");

    // The other member sees the deleted status and its Tasks under In review in the list and Kanban.
    await expect(ownerList.getByRole("link", { name: /Staging task 1, In review,/ })).toBeVisible();
    const headers = ownerList.locator('[data-slot="task-group-header"]');
    await expect(headers.filter({ hasText: "In review" })).toContainText("6");
    await expect(ownerList.locator('[data-status-id="status_staging"]')).toHaveCount(0);
    await owner.getByRole("radio", { name: "Kanban" }).click();
    const board = owner.getByRole("region", { name: "Task Kanban" });
    await expect(board.getByRole("region", { name: "Staging", exact: true })).toHaveCount(0);
    const reviewColumn = board.getByRole("region", { name: "In review", exact: true });
    await expect(reviewColumn).toContainText("Staging task 1");
    await expect(reviewColumn).toContainText("Staging task 4");

    // Undo restores the status row, its Task count, and the Tasks in the list and Kanban.
    await notice.getByRole("button", { name: /Undo/ }).click();
    await expect(notice).toHaveCount(0);
    await expect(statusRow(settings, "Staging")).toBeVisible();
    await expect(
      statusRow(settings, "In review").getByRole("link", { name: /2 Tasks in In review/ }),
    ).toBeVisible();
    await expect(
      statusRow(settings, "Staging").getByRole("link", { name: /4 Tasks in Staging/ }),
    ).toBeVisible();
    const restoredColumn = board.getByRole("region", { name: "Staging", exact: true });
    await expect(restoredColumn).toContainText("Staging task 1");
    const restoredReview = board.getByRole("region", { name: "In review", exact: true });
    await expect(restoredReview).not.toContainText("Staging task 1");
    await owner.getByRole("radio", { name: "List", exact: true }).click();
    await expect(ownerList.getByRole("link", { name: /Staging task 1, Staging,/ })).toBeVisible();
    await expect(headers.filter({ hasText: "In review" })).toContainText("2");

    // The Task page status menu lists the Payments statuses grouped by category.
    await ownerList.getByRole("link", { name: /Fix Safari pay click/ }).click();
    await expect(
      owner.getByRole("heading", { name: "Fix Safari pay click", level: 1 }),
    ).toBeVisible();
    await owner.getByRole("button", { name: "Status: In review" }).click();
    await expect(owner.getByRole("dialog", { name: "Change status" })).toBeVisible();
    await captureProjectDesign(owner, platform, "DeskTaskDetail", { state: "status-menu" }, [
      "wide",
    ]);
    await owner.keyboard.press("Escape");
    await owner.setViewportSize({ width: 1100, height: 900 });
    await owner.getByRole("button", { name: "Status: In review" }).click();
    await captureProjectDesign(owner, platform, "DeskTaskDetail", { state: "status-menu" }, [
      "narrow",
    ]);
    await owner.keyboard.press("Escape");
    await owner.setViewportSize({ width: 1440, height: 900 });

    // A status with no Tasks and no roles deletes at once, without the picker, and Undo restores it.
    await fixture.client.mutate({
      type: "taskStatuses.create",
      mutationId: crypto.randomUUID(),
      payload: {
        id: "status_empty",
        name: "Empty",
        category: "started",
        position: 4,
        color: "label-orange",
      },
    });
    const emptyRow = statusRow(settings, "Empty");
    await expect(emptyRow).toBeVisible();
    await emptyRow.getByRole("button", { name: "Actions for Empty" }).click();
    await member.getByRole("menuitem", { name: "Delete…" }).click();
    await expect(member.getByRole("dialog", { name: /Move Empty/ })).toHaveCount(0);
    await expect(settings.getByRole("listitem", { name: /^Empty,/ })).toHaveCount(0);
    await expect(notice).toContainText("Empty deleted");
    await expect(notice).not.toContainText("now show");
    await notice.getByRole("button", { name: /Undo/ }).click();
    await expect(statusRow(settings, "Empty")).toBeVisible();
  } finally {
    await fixture.dispose();
  }
}

test("deletes a status into another, undoes it, and reports notices", async ({ browser }) => {
  await verifyStatusDelete(browser, "web");
});

test("deletes a status into another, undoes it, and reports notices in Electron @desktop", async ({
  browser,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Set SIGO_TEST_DESKTOP=1 for desktop E2E.");
  await verifyStatusDelete(browser, "desktop");
});

test("shows the deleted status notice after an offline Task status write replays", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser, "web");
  try {
    const mutate = (type: string, payload: unknown) =>
      fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
    await mutate("taskStatuses.create", {
      id: "status_staging",
      name: "Staging",
      category: "started",
      position: 3,
      color: "label-violet",
    });
    const created = await mutate(CREATE_TASK_MUTATION, {
      id: "offline-status-task",
      title: "Fix Safari pay click",
      statusId: "status_in_progress",
    });
    const taskId = (created.result as { task: { id: string } }).task.id;
    const page = await fixture.openOwner();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const task = page.getByRole("link", { name: /Fix Safari pay click/ });
    const picker = page.getByRole("dialog", { name: "Change status" });
    const notice = page.locator('[data-slot="task-toast"]');
    await task.focus();
    await page.context().setOffline(true);
    await expect(page.locator('[data-slot="workspace-offline-status"]')).toBeVisible();
    await page.keyboard.press("s");
    await expect(picker).toBeVisible();
    await picker.getByRole("option", { name: "Staging", exact: true }).click();
    await expect(picker).toBeHidden();
    const memberClient = createWorkspaceHttpClient({
      workspaceId: fixture.workspace.id,
      serviceOrigin: fixture.service.origin.origin,
      getToken: () => fixture.member.sessionToken,
    });
    await memberClient.mutate({
      type: "taskStatuses.delete",
      mutationId: crypto.randomUUID(),
      payload: { id: "status_staging", targetId: "status_in_review" },
    });
    await page.context().setOffline(false);
    await expect(page.locator('[data-slot="workspace-offline-status"]')).toHaveCount(0);
    await expect(notice).toContainText("PAY-1 moved to In review");
    await expect(notice).toContainText("Mei deleted Staging.");
    await expect(task).toHaveAttribute("aria-label", /In review,/);
    await expect(page.locator(`[data-task-id="${taskId}"]`)).toBeVisible();
  } finally {
    await fixture.dispose();
  }
});
