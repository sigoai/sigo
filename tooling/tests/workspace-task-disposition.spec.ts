import { expect, test, type Browser } from "@playwright/test";

import {
  CREATE_MANY_TASKS_MUTATION,
  CREATE_TASK_MUTATION,
  TASKS_COLLECTION,
  GET_TASK_CONTEXT_QUERY,
  UPDATE_TASK_MUTATION,
  createTaskResultSchema,
  taskContextSchema,
  taskRowSchema,
  type CreateTaskInput,
  type TaskRow,
} from "../../contexts/tasks/src/contract.ts";
import {
  projectMod,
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

async function statusOf(fixture: ProjectAcceptance, task: TaskRow) {
  const response = await fixture.client.query({
    type: GET_TASK_CONTEXT_QUERY,
    payload: { taskId: task.id },
  });
  return taskContextSchema.parse(response.result).task.statusId;
}

async function setStatus(fixture: ProjectAcceptance, task: TaskRow, statusId: string) {
  await fixture.client.mutate({
    mutationId: crypto.randomUUID(),
    type: UPDATE_TASK_MUTATION,
    payload: { id: task.id, statusId },
  });
}

async function verifyDisposition(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const parent = await createTask(fixture, { title: "Safari checkout fixes" });
    const completed = await createTask(fixture, {
      title: "Checkout test matrix",
      parentTaskId: parent.id,
      statusId: "status_accepted",
    });
    const open = await createTask(fixture, {
      title: "Check the Apple Pay sheet",
      parentTaskId: completed.id,
      statusId: "status_in_progress",
    });
    const canceled = await createTask(fixture, {
      title: "Support obsolete Safari",
      parentTaskId: parent.id,
      statusId: "status_duplicate",
    });

    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const list = page.getByRole("region", { name: "Task groups" });
    const parentLink = list.getByRole("link", { name: /Safari checkout fixes/ });
    const parentRow = list.locator('[data-slot="task-row"]').filter({
      has: page.getByRole("link", { name: /Safari checkout fixes/ }),
    });
    await parentLink.click();
    const detail = page.locator('[data-slot="task-detail-view"]');
    const section = detail.getByRole("region", { name: "Sub-tasks" });
    const toast = page.locator('[data-slot="task-toast"]');
    const prompt = detail.getByText("All sub-tasks are done.", { exact: true });
    const shot = (state: string, includeTaskToast = false) =>
      captureProjectDesign(page, platform, "DeskTaskDetail", { state }, ["wide", "narrow"], {
        includeTaskToast,
      });
    const undo = () => toast.getByRole("button", { name: /^Undo/ }).click();

    await expect(section.getByRole("button", { name: "1/1 sub-tasks completed" })).toBeVisible();
    await expect(prompt).toHaveCount(0);
    await shot("direct-done");
    await detail.getByRole("button", { name: "Status: Planned", exact: true }).click();
    await page.getByRole("menuitem", { name: "Accepted", exact: true }).click();

    await expect(
      detail.getByRole("button", { name: "Status: Accepted", exact: true }).first(),
    ).toBeVisible();
    await expect(toast).toContainText("PAY-1 accepted. 1 sub-task is still open.");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect.poll(() => statusOf(fixture, parent)).toBe("status_accepted");
    expect(await statusOf(fixture, open)).toBe("status_in_progress");
    await shot("closed", true);
    await toast.getByRole("button", { name: "Complete all" }).click();
    await expect(toast).toContainText("PAY-1 and 1 sub-task accepted");
    await expect.poll(() => statusOf(fixture, open)).toBe("status_accepted");
    expect(await statusOf(fixture, canceled)).toBe("status_duplicate");
    await shot("completed-all", true);
    await undo();
    await expect.poll(() => statusOf(fixture, parent)).toBe("status_planned");
    expect(await statusOf(fixture, open)).toBe("status_in_progress");
    expect(await statusOf(fixture, completed)).toBe("status_accepted");

    await detail.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Cancel Task", exact: true }).click();
    await expect(toast).toContainText("PAY-1 canceled. 1 sub-task is still open.");
    await shot("canceled", true);
    await toast.getByRole("button", { name: "Cancel all" }).click();
    await expect.poll(() => statusOf(fixture, open)).toBe("status_canceled");
    expect(await statusOf(fixture, completed)).toBe("status_accepted");
    expect(await statusOf(fixture, canceled)).toBe("status_duplicate");

    if (platform === "web") {
      await page.context().setOffline(true);
      await expect(page.locator('[data-slot="workspace-offline-status"]')).toBeVisible();
      await undo();
      await setStatus(fixture, open, "status_backlog");
      await page.context().setOffline(false);
      await expect(toast).toContainText("Could not undo");
      await expect(toast).toContainText(/a Task's status has changed/i);
      await shot("undo-conflict", true);
      expect(await statusOf(fixture, parent)).toBe("status_canceled");
      expect(await statusOf(fixture, open)).toBe("status_backlog");
      await setStatus(fixture, parent, "status_planned");
      await setStatus(fixture, open, "status_in_progress");
    } else {
      await undo();
      await expect.poll(() => statusOf(fixture, parent)).toBe("status_planned");
    }

    await detail
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("button", { name: "Payments" })
      .click();
    await parentLink.focus();
    await page.keyboard.press("s");
    await page.getByRole("menuitem", { name: "Accepted", exact: true }).click();
    await expect(toast).toContainText("PAY-1 accepted. 1 sub-task is still open.");
    await undo();
    await expect.poll(() => statusOf(fixture, parent)).toBe("status_planned");

    await parentRow.getByRole("button", { name: "Status: Planned" }).click();
    await page.getByRole("menuitem", { name: "Canceled", exact: true }).click();
    await expect(toast.getByRole("button", { name: "Cancel all" })).toBeVisible();
    await undo();
    await expect.poll(() => statusOf(fixture, parent)).toBe("status_planned");

    if (platform === "web") {
      await page.context().setOffline(true);
      await expect(page.locator('[data-slot="workspace-offline-status"]')).toBeVisible();
      await parentRow.getByRole("button", { name: "Status: Planned" }).click();
      await page.getByRole("menuitem", { name: "Accepted", exact: true }).click();
      await toast.getByRole("button", { name: "Complete all" }).click();
      await expect(toast).toContainText("PAY-1 and 1 sub-task accepted");
      await undo();
      await expect(parentLink).toBeVisible();
      await page.context().setOffline(false);
      await expect(page.locator('[data-slot="workspace-offline-status"]')).toHaveCount(0);
      expect(await statusOf(fixture, parent)).toBe("status_planned");
      expect(await statusOf(fixture, open)).toBe("status_in_progress");
    }

    await page.getByRole("radio", { name: "Kanban" }).click();
    const board = page.getByRole("region", { name: "Task Kanban" });
    const card = board.getByRole("article").filter({ hasText: "Safari checkout fixes" });
    await card.getByRole("button", { name: "Status: Planned" }).click();
    await page.getByRole("menuitem", { name: "Accepted", exact: true }).click();
    await expect(toast.getByRole("button", { name: "Complete all" })).toBeVisible();
    await page.keyboard.press(`${projectMod}+z`);
    await expect.poll(() => statusOf(fixture, parent)).toBe("status_planned");

    await card.getByRole("button", { name: /Safari checkout fixes/ }).click();
    await section.getByRole("button", { name: "Hide completed" }).click();
    await section.getByRole("button", { name: "Sub-tasks", exact: true }).click();
    await expect(prompt).toHaveCount(0);
    await setStatus(fixture, open, "status_accepted");
    await expect(prompt).toBeVisible();
    expect(await statusOf(fixture, parent)).toBe("status_planned");
    await detail.getByRole("button", { name: "Mark as Accepted" }).click();
    await expect.poll(() => statusOf(fixture, parent)).toBe("status_accepted");
    await expect(prompt).toHaveCount(0);
    await undo();

    await section.getByRole("button", { name: "Sub-tasks", exact: true }).click();
    await section.getByRole("button", { name: "Hide completed" }).click();
    await expect(prompt).toBeVisible();
    await shot("all-done");
  } finally {
    await fixture.dispose();
  }
}

test("Closing parent Tasks on the Web", async ({ browser }) => {
  test.setTimeout(160_000);
  await verifyDisposition(browser, "web");
});

test("Closing parent Tasks in Electron @desktop", async ({ browser }) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires Electron");
  test.setTimeout(160_000);
  await verifyDisposition(browser, "desktop");
});

async function verifyDispositionLimit(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const parent = await createTask(fixture, { title: "Release checklist" });
    for (let batch = 0; batch < 10; batch += 1) {
      await fixture.client.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_MANY_TASKS_MUTATION,
        payload: {
          tasks: Array.from({ length: 50 }, (_, index) => ({
            id: crypto.randomUUID(),
            title: `Release check ${String(batch * 50 + index + 1)}`,
            parentTaskId: parent.id,
          })),
        },
      });
    }
    async function count(statusId: string) {
      const snapshot = await fixture.client.pull({ sinceSeq: 0 });
      if (snapshot.mode !== "snapshot") throw new Error("Expected Task snapshot.");
      const rows = snapshot.collections.find(({ collection }) => collection === TASKS_COLLECTION);
      return taskRowSchema
        .array()
        .parse(rows?.items)
        .filter((task) => task.statusId === statusId).length;
    }
    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    await page.getByRole("link", { name: "Release checklist", exact: false }).click();
    const detail = page.locator('[data-slot="task-detail-view"]');
    const section = detail.getByRole("region", { name: "Sub-tasks" });
    await section.getByRole("button", { name: "Sub-tasks", exact: true }).click();
    const toast = page.locator('[data-slot="task-toast"]');
    async function acceptParent() {
      await detail.getByRole("button", { name: "Status: Planned", exact: true }).click();
      await page.getByRole("menuitem", { name: "Accepted", exact: true }).click();
    }
    const undo = () => toast.getByRole("button", { name: /^Undo/ }).click();

    await acceptParent();
    await expect(toast).toContainText("500 sub-tasks are still open.");
    await toast.getByRole("button", { name: "Complete all" }).click();
    await expect.poll(() => count("status_accepted")).toBe(501);
    await undo();
    await expect.poll(() => count("status_planned")).toBe(501);

    await createTask(fixture, { title: "One more release check", parentTaskId: parent.id });
    await expect(section.getByRole("button", { name: "0/501 sub-tasks completed" })).toBeVisible();
    await acceptParent();
    await expect(toast).toContainText("501 sub-tasks are still open.");
    await expect(toast).toContainText("Only up to 500");
    await expect(toast.getByRole("button", { name: "Complete all" })).toHaveCount(0);
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskDetail",
      { state: "closed-limit" },
      ["wide", "narrow"],
      {
        includeTaskToast: true,
      },
    );
    await expect.poll(() => count("status_accepted")).toBe(1);
    await undo();
    await expect.poll(() => count("status_planned")).toBe(502);
  } finally {
    await fixture.dispose();
  }
}

test("Parent close limit on the Web", async ({ browser }) => {
  test.setTimeout(160_000);
  await verifyDispositionLimit(browser, "web");
});

test("Parent close limit in Electron @desktop", async ({ browser }) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires Electron");
  test.setTimeout(160_000);
  await verifyDispositionLimit(browser, "desktop");
});
