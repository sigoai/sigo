import { expect, test, type Browser } from "@playwright/test";
import axe from "axe-core";

import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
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

async function verifySelection(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const first = await createTask(fixture, { title: "Check Apple Pay", priority: "medium" });
    const child = await createTask(fixture, {
      title: "Verify the payment sheet",
      priority: "low",
      parentTaskId: first.id,
    });
    const third = await createTask(fixture, {
      title: "Write release notes",
      statusId: "status_backlog",
    });
    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const list = page.getByRole("region", { name: "Task groups" });
    const bar = page.getByRole("toolbar", { name: "Selected Tasks" });
    const notice = page.locator('[data-slot="task-toast"]');
    const firstLink = list.getByRole("link", { name: /Check Apple Pay,/ });
    const childLink = list.getByRole("link", { name: /Verify the payment sheet/ });
    const firstCheckbox = list.getByRole("checkbox", { name: `Select ${first.identifier}` });
    const childCheckbox = list.getByRole("checkbox", { name: `Select ${child.identifier}` });

    await firstLink.focus();
    const firstBefore = await firstLink.boundingBox();
    await page.keyboard.press("x");
    await expect(firstCheckbox).toBeChecked();
    expect((await firstLink.boundingBox())?.x).toBe(firstBefore?.x);
    await childLink.click({ modifiers: ["Shift"] });
    await expect(childCheckbox).toBeChecked();
    await expect(bar).toContainText("2 selected");
    await page.evaluate(axe.source);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveClass(
        colorScheme === "dark" ? /(?:^| )dark(?: |$)/ : /^(?!.*\bdark\b)/,
      );
      await expect
        .poll(() =>
          page.evaluate(async () => {
            const engine = Reflect.get(window, "axe") as typeof import("axe-core");
            return (await engine.run('[data-slot="task-bulk-bar"]')).violations;
          }),
        )
        .toEqual([]);
    }
    await captureProjectDesign(page, platform, "DeskTaskList", { tab: "tasks", state: "bulk" });

    await page.keyboard.press("p");
    const menu = page.getByRole("menu");
    await expect(menu).toHaveAttribute("data-side", "top");
    await menu.getByRole("menuitem", { name: "High", exact: true }).click();
    await expect(notice).toContainText("Priority changed on 2 Tasks");
    const barBounds = await bar.boundingBox();
    const noticeBounds = await notice.boundingBox();
    if (!noticeBounds || !barBounds)
      throw new Error("The Task toolbar and notice must be visible.");
    expect(noticeBounds.y + noticeBounds.height).toBeLessThan(barBounds.y);
    await expect.poll(async () => (await readTask(fixture, child)).priority).toBe("high");
    expect((await readTask(fixture, first)).priority).toBe("high");
    await page.keyboard.press(`${projectMod}+z`);
    await expect.poll(async () => (await readTask(fixture, first)).priority).toBe("medium");
    expect((await readTask(fixture, child)).priority).toBe("low");

    await page.keyboard.press("s");
    await page.getByRole("menuitem", { name: "In progress", exact: true }).click();
    await expect
      .poll(async () => (await readTask(fixture, first)).statusId)
      .toBe("status_in_progress");
    expect((await readTask(fixture, child)).statusId).toBe("status_in_progress");
    await notice.getByRole("button", { name: /^Undo/ }).click();
    await expect.poll(async () => (await readTask(fixture, child)).statusId).toBe("status_planned");

    await page.keyboard.press("a");
    await page.getByRole("menuitem", { name: "Mei (you)", exact: true }).click();
    await expect
      .poll(async () => (await readTask(fixture, child)).ownerId)
      .toBe(fixture.member.accountId);
    expect((await readTask(fixture, first)).ownerId).toBe(fixture.member.accountId);
    await notice.getByRole("button", { name: /^Undo/ }).click();
    await expect.poll(async () => (await readTask(fixture, first)).ownerId).toBeNull();
    expect((await readTask(fixture, child)).ownerId).toBeNull();

    await page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);
    await firstCheckbox.focus();
    await page.keyboard.press("Space");
    await expect(firstCheckbox).toBeChecked();
    await childCheckbox.focus();
    await page.keyboard.press("Space");
    await expect(childCheckbox).toBeChecked();
    await bar.getByRole("button", { name: "Delete", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(firstLink).toHaveCount(0);
    await expect(childLink).toHaveCount(0);
    await expect(notice).toContainText("2 Tasks deleted");
    await notice.getByRole("button", { name: /^Undo/ }).click();
    await expect(firstLink).toBeVisible();
    await expect(childLink).toBeVisible();

    const thirdCheckbox = list.getByRole("checkbox", { name: `Select ${third.identifier}` });
    await thirdCheckbox.focus();
    await page.keyboard.press("Space");
    await expect(bar).toContainText("1 selected");
    await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: DELETE_TASK_MUTATION,
      payload: { id: third.id },
    });
    await expect(bar).toHaveCount(0);

    if (platform === "web") {
      const guest = await fixture.openGuest();
      await guest.getByRole("tab", { name: "Tasks", exact: true }).click();
      const guestList = guest.getByRole("region", { name: "Task groups" });
      await expect(guestList.getByRole("link", { name: /Check Apple Pay/ }).first()).toBeVisible();
      await expect(guestList.getByRole("checkbox")).toHaveCount(0);
      await guest.keyboard.press("x");
      await expect(guest.getByRole("toolbar", { name: "Selected Tasks" })).toHaveCount(0);
    }
  } finally {
    await fixture.dispose();
  }
}

test("bulk Task selection and Undo on the Web", async ({ browser }) => {
  await verifySelection(browser, "web");
});

test("bulk Task selection and Undo in Electron @desktop", async ({ browser }) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Set SIGO_TEST_DESKTOP=1 to run Electron.");
  await verifySelection(browser, "desktop");
});
