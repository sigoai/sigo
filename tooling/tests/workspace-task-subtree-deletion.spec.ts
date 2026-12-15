import { expect, test, type Browser } from "@playwright/test";

import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  GET_TASK_CONTEXT_QUERY,
} from "../../contexts/tasks/src/contract.ts";
import { CREATE_PROJECT_MUTATION } from "../../contexts/workspaces/src/contract.ts";
import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

async function verifySubtreeDeletion(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const { client, openMember, openOwner } = fixture;
    const rootId = crypto.randomUUID();
    const childId = crypto.randomUUID();
    const nestedId = crypto.randomUUID();
    for (const payload of [
      { id: rootId, title: "Safari checkout fixes" },
      { id: childId, title: "Fix Safari pay click", parentTaskId: rootId },
      { id: nestedId, title: "Test keyboard activation", parentTaskId: childId },
      { id: crypto.randomUUID(), title: "Publish release notes" },
    ]) {
      await client.mutate({ mutationId: crypto.randomUUID(), type: CREATE_TASK_MUTATION, payload });
    }
    const page = await openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const listUrl = page.url();
    const detailUrl = (identifier: string) => {
      const url = new URL(listUrl);
      url.searchParams.set("task", identifier);
      return url.href;
    };
    const openTask = (identifier: string) => page.goto(detailUrl(identifier));
    const deleteSelectedTask = async () => {
      await page.getByRole("button", { name: "More actions", exact: true }).click();
      await page.getByRole("menuitem", { name: /Delete Task/ }).click();
    };
    const readTask = (taskId: string) =>
      client
        .query({
          type: GET_TASK_CONTEXT_QUERY,
          payload: { taskId },
        })
        .then(({ result }) => result);
    const toast = page.locator('[data-slot="task-toast"]');
    const undo = toast.getByRole("button", { name: /^Undo/ });

    await openTask("PAY-2");
    await expect(page.getByRole("heading", { name: "Fix Safari pay click" })).toBeVisible();
    await deleteSelectedTask();
    await expect(toast).toContainText("PAY-2 and 1 sub-task deleted");
    await expect(page.getByRole("heading", { name: "Safari checkout fixes" })).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskDetail",
      { state: "sub-task-deleted" },
      ["wide", "narrow"],
      { includeTaskToast: true },
    );
    await expect.poll(() => readTask(nestedId)).toBeNull();
    await undo.click();
    await expect
      .poll(() => readTask(nestedId))
      .toMatchObject({
        task: { identifier: "PAY-3", parentTaskId: childId },
      });

    await openTask("PAY-1");
    await expect(page.getByRole("heading", { name: "Safari checkout fixes" })).toBeVisible();
    await deleteSelectedTask();
    await expect(toast).toContainText("PAY-1 and 2 sub-tasks deleted");
    await expect.poll(() => readTask(nestedId)).toBeNull();
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "parent-deleted" },
      ["wide", "narrow"],
      { includeTaskToast: true },
    );

    await openTask("PAY-3");
    await expect(page.getByRole("heading", { name: "Deleted with PAY-1" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Restore PAY-1 and 2 sub-tasks" })).toBeVisible();
    await captureProjectDesign(page, platform, "DeskTaskDetail", { state: "deleted-with-parent" }, [
      "wide",
      "narrow",
    ]);
    await fixture.demoteMember();
    await openTask("PAY-3");
    await expect(page.getByRole("heading", { name: "Deleted with PAY-1" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Restore/ })).toHaveCount(0);
    await captureProjectDesign(page, platform, "DeskTaskDetail", { state: "deleted-no-restore" }, [
      "wide",
      "narrow",
    ]);

    const ownerPage = await openOwner();
    const ownerUrl = new URL(ownerPage.url());
    ownerUrl.searchParams.set("tab", "tasks");
    ownerUrl.searchParams.set("task", "PAY-3");
    await ownerPage.goto(ownerUrl.href);
    await ownerPage.getByRole("button", { name: "Restore PAY-1 and 2 sub-tasks" }).click();
    await expect(
      ownerPage.getByRole("heading", { name: "Test keyboard activation" }),
    ).toBeVisible();
    await expect
      .poll(() => readTask(childId))
      .toMatchObject({
        task: { identifier: "PAY-2", parentTaskId: rootId },
      });
    await expect
      .poll(() => readTask(nestedId))
      .toMatchObject({
        task: { identifier: "PAY-3", parentTaskId: childId },
      });
  } finally {
    await fixture.dispose();
  }
}

test("deletes a Task subtree, undoes it, and restores it from a descendant", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  await verifySubtreeDeletion(browser, "web");
});

test("deletes and restores a Task subtree in Electron @desktop", async ({ browser }) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires an Electron graphical session.");
  test.setTimeout(150_000);
  await verifySubtreeDeletion(browser, "desktop");
});

async function verifyOfflineRecovery(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const { client, openMember } = fixture;
    const parentId = crypto.randomUUID();
    const noProjectParentId = crypto.randomUUID();
    const projectId = crypto.randomUUID();
    await client.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_PROJECT_MUTATION,
      payload: { id: projectId, name: "Payments v2" },
    });
    for (const payload of [
      { id: parentId, title: "Safari checkout fixes", projectId },
      { id: noProjectParentId, title: "Independent refactor" },
    ]) {
      await client.mutate({ mutationId: crypto.randomUUID(), type: CREATE_TASK_MUTATION, payload });
    }

    const page = await openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const listUrl = page.url();
    for (const task of [
      {
        taskId: parentId,
        parentIdentifier: "PAY-1",
        title: "Recover the payment integration",
        expectedLocation: "in Payments v2",
        designState: "offline-top-level",
      },
      {
        taskId: noProjectParentId,
        parentIdentifier: "PAY-2",
        title: "Recover the standalone refactor",
        expectedLocation: "without a Project",
        designState: "offline-no-project",
      },
    ]) {
      const url = new URL(listUrl);
      url.searchParams.set("task", task.parentIdentifier);
      await page.goto(url.href);
      const add = page.getByRole("button", { name: /Add sub-task/ });
      await expect(add).toBeVisible();
      await page.context().setOffline(true);
      try {
        await add.click();
        await page.getByRole("textbox", { name: "Sub-task title" }).fill(task.title);
        await page.getByRole("textbox", { name: "Sub-task title" }).press("Enter");
        await expect(page.getByRole("button", { name: task.title, exact: true })).toBeVisible();
        await client.mutate({
          mutationId: crypto.randomUUID(),
          type: DELETE_TASK_MUTATION,
          payload: { id: task.taskId, subtree: true },
        });
      } finally {
        await page.context().setOffline(false);
      }
      await expect(page.getByRole("heading", { name: task.title })).toBeVisible();
      await expect(
        page.getByRole("status").filter({ hasText: task.expectedLocation }),
      ).toBeVisible();
      await expect(
        page.getByText(`Its former parent ${task.parentIdentifier} was deleted.`, { exact: true }),
      ).toBeVisible();
      await captureProjectDesign(
        page,
        platform,
        "DeskTaskDetail",
        { state: task.designState },
        ["wide", "narrow"],
        { includeTaskToast: true },
      );
      await expect(page.getByText("Parent removed", { exact: true })).toBeVisible();
    }
  } finally {
    await fixture.dispose();
  }
}

test("recovers a sub-task after its parent was deleted while offline", async ({ browser }) => {
  test.setTimeout(150_000);
  await verifyOfflineRecovery(browser, "web");
});

test("recovers an offline sub-task in Electron @desktop", async ({ browser }) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires an Electron graphical session.");
  test.setTimeout(150_000);
  await verifyOfflineRecovery(browser, "desktop");
});
