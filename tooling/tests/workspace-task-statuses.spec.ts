import { expect, test, type Browser } from "@playwright/test";

import {
  CREATE_TASK_MUTATION,
  GET_TASK_CONTEXT_QUERY,
  createTaskResultSchema,
  taskContextSchema,
  type CreateTaskInput,
  type TaskRow,
} from "../../contexts/tasks/src/contract.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectAcceptance,
  type ProjectPlatform,
} from "./project-acceptance-fixture.ts";

async function createTask(fixture: ProjectAcceptance, input: Omit<CreateTaskInput, "id">) {
  const ack = await fixture.client.mutate({
    mutationId: crypto.randomUUID(),
    type: CREATE_TASK_MUTATION,
    payload: { id: crypto.randomUUID(), ...input },
  });
  return createTaskResultSchema.parse(ack.result).task;
}

async function readTask(fixture: ProjectAcceptance, task: TaskRow) {
  const ack = await fixture.client.query({
    type: GET_TASK_CONTEXT_QUERY,
    payload: { taskId: task.id },
  });
  return taskContextSchema.parse(ack.result).task;
}

async function verifyTaskStatuses(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const first = await createTask(fixture, {
      title: "Fix Safari pay click",
      statusId: "status_in_progress",
      priority: "high",
    });
    const second = await createTask(fixture, {
      title: "Review checkout copy",
      statusId: "status_in_review",
      priority: "medium",
    });
    await createTask(fixture, {
      title: "Plan release notes",
      statusId: "status_planned",
      priority: "low",
    });
    await createTask(fixture, {
      title: "Accepted work",
      statusId: "status_accepted",
      priority: "medium",
    });

    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const list = page.getByRole("region", { name: "Task groups" });
    const notice = page.locator('[data-slot="task-toast"]');
    const firstLink = list.getByRole("link", { name: /Fix Safari pay click,/ });
    const secondLink = list.getByRole("link", { name: /Review checkout copy,/ });

    // `S` opens the grouped StatusPicker; typing filters names and descriptions immediately.
    await firstLink.focus();
    await page.keyboard.press("s");
    const menu = page.getByRole("dialog", { name: "Change status" });
    const menuField = menu.getByRole("combobox", { name: "Change status…" });
    await expect(menu).toBeVisible();
    await expect(menuField).toBeFocused();
    await expect(menu.getByRole("option", { name: "In progress, current" })).toBeVisible();
    await expect(menu.getByRole("group", { name: "Backlog" })).toBeVisible();
    await menuField.fill("review");
    await expect(menu.getByRole("option", { name: "In review" })).toBeVisible();
    await expect(menu.getByRole("option", { name: "Backlog" })).toHaveCount(0);
    await expect(menu.getByRole("option", { name: "Planned" })).toHaveCount(0);
    await menu.getByRole("option", { name: "In review" }).click();
    await expect(menu).toBeHidden();
    await expect
      .poll(async () => (await readTask(fixture, first)).statusId)
      .toBe("status_in_review");
    await expect(notice).toContainText("PAY-1 moved to In review");
    await page.keyboard.press(`${projectMod}+z`);
    await expect
      .poll(async () => (await readTask(fixture, first)).statusId)
      .toBe("status_in_progress");

    // The toolbar Status filter lists categories with Task counts and selects a whole category.
    await page.getByRole("button", { name: "Status", exact: true }).click();
    const filter = page.getByRole("dialog", { name: "Filter by status" });
    const started = filter.getByRole("option", { name: "Any Started status, 2 Tasks" });
    await expect(started).toBeVisible();
    await expect(
      filter.getByRole("option", { name: "Any Unstarted status, 1 Tasks" }),
    ).toBeVisible();
    await expect(
      filter.getByRole("option", { name: "Any Completed status, 1 Tasks" }),
    ).toBeVisible();
    await started.click();
    await expect(started).toHaveAttribute("aria-checked", "true");
    await expect(filter.getByRole("option", { name: "In review, 1 Tasks" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Status Started" })).toBeVisible();
    await expect(list.getByRole("link", { name: /Fix Safari pay click,/ })).toBeVisible();
    await expect(list.getByRole("link", { name: /Review checkout copy,/ })).toBeVisible();
    await expect(list.getByRole("link", { name: /Plan release notes,/ })).toHaveCount(0);
    await expect(list.getByRole("link", { name: /Accepted work,/ })).toHaveCount(0);

    // Clearing the applied chip restores the full list.
    await page.getByRole("button", { name: "Clear the Status filter" }).click();
    await expect(list.getByRole("link", { name: /Plan release notes,/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Status Started" })).toHaveCount(0);

    // Bulk status change from the selection bar uses the same StatusPicker.
    await firstLink.focus();
    await page.keyboard.press("x");
    await secondLink.click({ modifiers: ["Shift"] });
    const bar = page.getByRole("toolbar", { name: "Selected Tasks" });
    await expect(bar).toContainText("2 selected");
    await page.keyboard.press("s");
    const bulkMenu = page.getByRole("dialog", { name: "Change status" });
    await expect(bulkMenu).toBeVisible();
    await bulkMenu.getByRole("option", { name: "Accepted" }).click();
    await expect
      .poll(async () => (await readTask(fixture, first)).statusId)
      .toBe("status_accepted");
    await expect
      .poll(async () => (await readTask(fixture, second)).statusId)
      .toBe("status_accepted");
    await expect(notice).toContainText("Status changed on 2 Tasks");
    await page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
}

test("StatusPicker status menu, bulk status change, and Status category filter", async ({
  browser,
}) => {
  await verifyTaskStatuses(browser, "web");
});

test("StatusPicker status menu, bulk status change, and Status category filter in Electron @desktop", async ({
  browser,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Set SIGO_TEST_DESKTOP=1 to run Electron.");
  await verifyTaskStatuses(browser, "desktop");
});
