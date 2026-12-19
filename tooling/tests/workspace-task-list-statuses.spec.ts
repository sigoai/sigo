import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

import {
  CREATE_TASK_MUTATION,
  GET_TASK_CONTEXT_QUERY,
  createTaskResultSchema,
  taskContextSchema,
  type CreateTaskInput,
  type TaskRow,
} from "../../contexts/tasks/src/contract.ts";
import {
  startProjectAcceptance,
  type ProjectAcceptance,
  type ProjectPlatform,
} from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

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

async function dragCardTo(page: Page, source: Locator, destination: Locator) {
  const dragData = await page.evaluateHandle(() => new DataTransfer());
  try {
    await source.dispatchEvent("dragstart", { dataTransfer: dragData });
    await destination.scrollIntoViewIfNeeded();
    await destination.dispatchEvent("dragover", { dataTransfer: dragData });
    await destination.dispatchEvent("drop", { dataTransfer: dragData });
  } finally {
    await dragData.dispose();
  }
}

async function verifyTaskListStatuses(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const mutate = (type: string, payload: Record<string, unknown>) =>
      fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
    await mutate("taskStatuses.create", {
      id: "status_next_up",
      name: "Next up",
      category: "unstarted",
      position: 1,
      color: "label-teal",
    });
    await mutate("taskStatuses.create", {
      id: "status_staging",
      name: "Staging",
      category: "started",
      position: 3,
      color: "label-violet",
    });

    const progressTask = await createTask(fixture, {
      title: "Safari checkout fixes",
      statusId: "status_in_progress",
      priority: "high",
    });
    const nextTask = await createTask(fixture, {
      title: "Apple Pay on web checkout",
      statusId: "status_next_up",
      priority: "high",
    });
    const stagingHigh = await createTask(fixture, {
      title: "Move invoices to the new PDF renderer",
      statusId: "status_staging",
      priority: "high",
    });
    const stagingLow = await createTask(fixture, {
      title: "Rotate webhook signing secrets",
      statusId: "status_staging",
      priority: "low",
    });
    const acceptedTask = await createTask(fixture, {
      title: "Accepted work",
      statusId: "status_accepted",
      priority: "medium",
    });
    const canceledTask = await createTask(fixture, {
      title: "Canceled work",
      statusId: "status_canceled",
      priority: "low",
    });
    await createTask(fixture, {
      title: "Duplicate work",
      statusId: "status_duplicate",
      priority: "low",
    });
    expect(nextTask.statusId).toBe("status_next_up");

    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const list = page.getByRole("region", { name: "Task groups" });
    const notice = page.locator('[data-slot="task-toast"]');
    await expect(list.getByRole("link", { name: /Safari checkout fixes/ })).toBeVisible();

    // Status groups follow list order: Staging (Started, last), In progress, Next up (Unstarted, last).
    const headers = list.locator('[data-slot="task-group-header"]');
    await expect(headers).toHaveCount(3);
    expect(
      await headers.evaluateAll((nodes) =>
        nodes.map((node) => [node.getAttribute("data-status-id"), node.textContent?.trim()]),
      ),
    ).toEqual([
      ["status_staging", "Staging2"],
      ["status_in_progress", "In progress1"],
      ["status_next_up", "Next up1"],
    ]);
    // Staging lists its higher-priority Task first.
    const stagedTitles = await list
      .locator('[data-slot="task-row"] a')
      .evaluateAll((nodes) => nodes.map((node) => node.textContent?.trim() ?? ""));
    expect(stagedTitles.indexOf("Move invoices to the new PDF renderer")).toBeLessThan(
      stagedTitles.indexOf("Rotate webhook signing secrets"),
    );

    // Each Completed and Canceled status folds into its own line, independent of the others.
    const acceptedToggle = list.getByRole("button", { name: /Accepted\s*1/ });
    const canceledToggle = list.getByRole("button", { name: /Canceled\s*1/ });
    const duplicateToggle = list.getByRole("button", { name: /Duplicate\s*1/ });
    await expect(acceptedToggle).toHaveAttribute("aria-expanded", "false");
    await expect(canceledToggle).toHaveAttribute("aria-expanded", "false");
    await expect(duplicateToggle).toHaveAttribute("aria-expanded", "false");
    await expect(list.getByText("Accepted work", { exact: true })).toHaveCount(0);
    await acceptedToggle.click();
    await expect(acceptedToggle).toHaveAttribute("aria-expanded", "true");
    await expect(list.getByRole("link", { name: /Accepted work/ })).toBeVisible();
    await expect(canceledToggle).toHaveAttribute("aria-expanded", "false");
    await expect(list.getByText("Canceled work", { exact: true })).toHaveCount(0);
    await canceledToggle.click();
    await expect(canceledToggle).toHaveAttribute("aria-expanded", "true");
    await expect(list.getByRole("link", { name: /Canceled work/ })).toBeVisible();
    await expect(duplicateToggle).toHaveAttribute("aria-expanded", "false");
    await acceptedToggle.click();
    await canceledToggle.click();

    const shot = (state: string, widths?: readonly ("wide" | "narrow")[]) =>
      captureProjectDesign(page, platform, "DeskTaskList", { tab: "tasks", state }, widths);
    await shot("all");

    // The Status filter picks any Started status and Next up; closed groups leave the list.
    await page.getByRole("button", { name: "Status", exact: true }).click();
    const statusFilter = page.getByRole("dialog", { name: "Filter by status" });
    await statusFilter.getByRole("option", { name: /^Any Started status/ }).click();
    await statusFilter.getByRole("option", { name: "Next up, 1 Tasks" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: /Status Started, Next up/ })).toBeVisible();
    await shot("status-filter", ["wide", "narrow"]);
    await page.getByRole("button", { name: /Clear the Status filter/ }).click();
    await expect(page.getByRole("link", { name: /Safari checkout fixes/ })).toBeVisible();

    // Kanban has one column per live status in settings order, with fixed 200px open columns.
    await page.getByRole("radio", { name: "Kanban" }).click();
    const board = page.getByRole("region", { name: "Task Kanban" });
    await expect(board.getByRole("heading")).toHaveText([
      "Backlog0",
      "Planned0",
      "Next up1",
      "In progress1",
      "In review0",
      "Changes requested0",
      "Staging2",
    ]);
    const backlog = board.getByRole("region", { name: "Backlog", exact: true });
    const inProgress = board.getByRole("region", { name: "In progress", exact: true });
    const staging = board.getByRole("region", { name: "Staging", exact: true });
    for (const column of [backlog, inProgress, staging]) {
      const box = await column.boundingBox();
      expect(box?.width).toBeCloseTo(200, 0);
    }
    const scroller = board.locator('[data-slot="task-kanban-scroll"]');
    expect(await scroller.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
    const closedColumns = board.getByRole("group", { name: "Closed columns" });
    await expect(
      closedColumns.getByRole("button", { name: /Accepted\s*1\s*Task, show column/ }),
    ).toBeVisible();
    await expect(
      closedColumns.getByRole("button", { name: /Canceled\s*1\s*Task, show column/ }),
    ).toBeVisible();
    await expect(
      closedColumns.getByRole("button", { name: /Duplicate\s*1\s*Task, show column/ }),
    ).toBeVisible();
    const closedBox = await closedColumns
      .getByRole("button", { name: /Accepted\s*1\s*Task/ })
      .boundingBox();
    expect(closedBox?.width).toBeCloseTo(36, 0);
    await shot("board", ["wide", "narrow"]);

    // Drag a card to another open status column: status changes and Undo restores it.
    const progressCard = inProgress.getByRole("article").filter({ hasText: progressTask.title });
    await dragCardTo(page, progressCard, staging);
    await expect
      .poll(async () => (await readTask(fixture, progressTask)).statusId)
      .toBe("status_staging");
    await expect(
      staging.getByRole("article").filter({ hasText: progressTask.title }),
    ).toBeVisible();
    await expect(notice).toContainText(`${progressTask.identifier} moved to Staging`);
    await notice.getByRole("button", { name: /^Undo/ }).click();
    await expect
      .poll(async () => (await readTask(fixture, progressTask)).statusId)
      .toBe("status_in_progress");
    await expect(
      inProgress.getByRole("article").filter({ hasText: progressTask.title }),
    ).toBeVisible();

    // Scroll the board to the end and capture the scrolled state.
    await scroller.evaluate((node) => {
      node.scrollLeft = node.scrollWidth;
    });
    await shot("board-scrolled", ["wide", "narrow"]);
    await scroller.evaluate((node) => {
      node.scrollLeft = 0;
    });

    // Dropping on a narrow closed column at the right edge changes status; Undo restores it.
    const acceptedNarrow = closedColumns.getByRole("button", { name: /Accepted\s*1\s*Task/ });
    await dragCardTo(page, progressCard, acceptedNarrow);
    await expect
      .poll(async () => (await readTask(fixture, progressTask)).statusId)
      .toBe("status_accepted");
    await expect(notice).toContainText(`${progressTask.identifier} moved to Accepted`);
    await expect(
      closedColumns.getByRole("button", { name: /Accepted\s*2\s*Tasks, show column/ }),
    ).toBeVisible();
    await notice.getByRole("button", { name: /^Undo/ }).click();
    await expect
      .poll(async () => (await readTask(fixture, progressTask)).statusId)
      .toBe("status_in_progress");
    await expect(closedColumns.getByRole("button", { name: /Accepted\s*1\s*Task/ })).toBeVisible();

    // Expanding a closed column keeps it pinned at the right edge outside the scrolled open strip.
    await closedColumns.getByRole("button", { name: /Accepted\s*1\s*Task, show column/ }).click();
    const acceptedExpanded = closedColumns.getByRole("region", { name: "Accepted", exact: true });
    await expect(acceptedExpanded).toBeVisible();
    await expect(scroller.getByRole("region", { name: "Accepted", exact: true })).toHaveCount(0);
    const boardBox = await board.boundingBox();
    const expandedBox = await acceptedExpanded.boundingBox();
    expect(boardBox).not.toBeNull();
    expect(expandedBox).not.toBeNull();
    expect((expandedBox?.x ?? 0) + (expandedBox?.width ?? 0)).toBeLessThanOrEqual(
      (boardBox?.x ?? 0) + (boardBox?.width ?? 0) + 1,
    );
    await dragCardTo(
      page,
      inProgress.getByRole("article").filter({ hasText: progressTask.title }),
      acceptedExpanded,
    );
    await expect
      .poll(async () => (await readTask(fixture, progressTask)).statusId)
      .toBe("status_accepted");
    await expect(
      acceptedExpanded.getByRole("article").filter({ hasText: progressTask.title }),
    ).toBeVisible();
    await notice.getByRole("button", { name: /^Undo/ }).click();
    await expect
      .poll(async () => (await readTask(fixture, progressTask)).statusId)
      .toBe("status_in_progress");
    await acceptedExpanded
      .getByRole("button", { name: /Accepted\s*1\s*Task, hide column/ })
      .click();
    await expect(closedColumns.getByRole("region", { name: "Accepted", exact: true })).toHaveCount(
      0,
    );
    await expect(closedColumns.getByRole("button", { name: /Accepted\s*1\s*Task/ })).toBeVisible();
    await expect(readTask(fixture, stagingHigh)).resolves.toMatchObject({
      statusId: "status_staging",
    });
    await expect(readTask(fixture, stagingLow)).resolves.toMatchObject({
      statusId: "status_staging",
    });
    await expect(readTask(fixture, acceptedTask)).resolves.toMatchObject({
      statusId: "status_accepted",
    });
    await expect(readTask(fixture, canceledTask)).resolves.toMatchObject({
      statusId: "status_canceled",
    });

    if (process.env.SIGO_DESIGN_SHOTS) {
      for (let index = 0; index < 14; index += 1) {
        await createTask(fixture, {
          title: `Scrolled backlog item ${String(index + 1)}`,
          statusId: "status_backlog",
          priority: index % 2 === 0 ? "low" : "none",
        });
      }
      await page.getByRole("radio", { name: "List", exact: true }).click();
      await list.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
      });
      await shot("scrolled-end", ["wide", "narrow"]);
    }
  } finally {
    await fixture.dispose();
  }
}

test("status-grouped Task list and Kanban status columns", async ({ browser }) => {
  test.setTimeout(160_000);
  await verifyTaskListStatuses(browser, "web");
});

test("status-grouped Task list and Kanban status columns in Electron @desktop", async ({
  browser,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Set SIGO_TEST_DESKTOP=1 to run Electron.");
  test.setTimeout(180_000);
  await verifyTaskListStatuses(browser, "desktop");
});
