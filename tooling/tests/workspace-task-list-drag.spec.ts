import { expect, test, type Browser, type Page } from "@playwright/test";

import { CREATE_TASK_MUTATION, createTaskResultSchema } from "../../contexts/tasks/src/contract.ts";
import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";
import { dragTaskPointer } from "./task-pointer-drag.ts";

async function chooseOrdering(page: Page, name: string) {
  await page.getByRole("button", { name: "Display", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Ordering/ }).hover();
  await page
    .getByRole("menu", { name: /^Ordering/ })
    .getByRole("menuitemradio", { name, exact: true })
    .click();
}

async function verifyListDrag(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: "taskStatuses.create",
      payload: {
        id: "status_next_up",
        name: "Next up",
        category: "unstarted",
        position: 1,
        color: "label-teal",
      },
    });
    const create = async (title: string, statusId: string, priority = "high") =>
      createTaskResultSchema.parse(
        (
          await fixture.client.mutate({
            mutationId: crypto.randomUUID(),
            type: CREATE_TASK_MUTATION,
            payload: { id: crypto.randomUUID(), title, statusId, priority },
          })
        ).result,
      ).task;
    const planned = await create("Reconcile failed payouts", "status_planned");
    const first = await create("Rotate webhook signing secrets", "status_next_up");
    const second = await create("Check Apple Pay fallback", "status_next_up");
    const third = await create("Fix Safari checkout", "status_in_progress");
    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const observer = await fixture.openOwner();
    await observer.getByRole("tab", { name: "Tasks", exact: true }).click();
    await chooseOrdering(page, "Manual");
    await chooseOrdering(observer, "Manual");
    const list = page.getByRole("region", { name: "Task groups" });
    const observerList = observer.getByRole("region", { name: "Task groups" });
    const row = (id: string) => list.locator('[data-slot="task-row"][data-task-id="' + id + '"]');
    const ids = (scope: typeof list) =>
      scope
        .locator('[data-slot="task-row"]')
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-task-id")));
    await expect.poll(() => ids(list)).toEqual([third.id, second.id, first.id, planned.id]);
    await dragTaskPointer(page, row(planned.id).getByRole("link"), row(first.id), "top");
    await expect(list.getByText("Status → Next up", { exact: true })).toBeVisible();
    await expect(list.locator("[data-active-list-gap]")).toBeVisible();
    await expect(row(planned.id)).toHaveCSS("opacity", "0.25");
    const overlay = page.locator('[data-slot="task-list-drag-overlay"]');
    await expect(overlay).toBeVisible();
    await expect(overlay).toHaveCSS("scale", "none");
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "list-drag" },
      ["wide"],
    );
    await page.mouse.up();
    await expect.poll(() => ids(list)).toEqual([third.id, second.id, planned.id, first.id]);
    await expect.poll(() => ids(observerList)).toEqual([third.id, second.id, planned.id, first.id]);
    await dragTaskPointer(page, row(first.id).getByRole("link"), row(second.id), "top");
    await expect(list.locator("[data-active-list-gap]")).toBeVisible();
    await page.mouse.up();
    await expect.poll(() => ids(list)).toEqual([third.id, first.id, second.id, planned.id]);
    await expect.poll(() => ids(observerList)).toEqual([third.id, first.id, second.id, planned.id]);
    await page.locator('[data-slot="task-toast"]').getByRole("button", { name: /^Undo/ }).click();
    await expect.poll(() => ids(observerList)).toEqual([third.id, second.id, planned.id, first.id]);
    await chooseOrdering(page, "Priority");
    await dragTaskPointer(page, row(planned.id).getByRole("link"), row(third.id));
    await expect(list.getByText("Sorted by Priority", { exact: false })).toBeVisible();
    await expect(list.getByText("Placed by Priority", { exact: false })).toBeVisible();
    await expect(list.locator("[data-active-list-gap]")).toHaveCount(0);
    await page.mouse.up();
    await expect(row(planned.id).getByRole("link")).toHaveAccessibleName(/In progress/);
  } finally {
    await fixture.dispose();
  }
}

test("List pointer drag changes groups and shares Manual order", async ({ browser }) => {
  test.setTimeout(180_000);
  await verifyListDrag(browser, "web");
});

test("List pointer drag changes groups and shares Manual order in Electron @desktop", async ({
  browser,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Set SIGO_TEST_DESKTOP=1 to run Electron.");
  test.setTimeout(180_000);
  await verifyListDrag(browser, "desktop");
});
