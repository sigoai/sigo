import { expect, test, type Browser, type Page } from "@playwright/test";

import {
  CREATE_TASK_MUTATION,
  createTaskResultSchema,
  type CreateTaskInput,
} from "../../contexts/tasks/src/contract.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectPlatform,
} from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

async function orderingMenu(page: Page) {
  await page.getByRole("button", { name: "Display", exact: true }).click();
  const trigger = page.getByRole("menuitem", { name: /^Ordering/ });
  await trigger.hover();
  const menu = page.getByRole("menu", { name: /^Ordering/ });
  await expect(menu).toBeVisible();
  return menu;
}

async function chooseOrdering(page: Page, name: string) {
  const menu = await orderingMenu(page);
  await menu.getByRole("menuitemradio", { name, exact: true }).click();
}

async function verifyManualOrder(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const create = async (input: Omit<CreateTaskInput, "id">) =>
      createTaskResultSchema.parse(
        (
          await fixture.client.mutate({
            mutationId: crypto.randomUUID(),
            type: CREATE_TASK_MUTATION,
            payload: { id: crypto.randomUUID(), statusId: "status_planned", ...input },
          })
        ).result,
      ).task;
    const first = await create({
      title: "Reconcile failed payouts",
      priority: "urgent",
      dueDate: "2027-01-02",
    });
    const second = await create({
      title: "Remove the legacy coupon table",
      priority: "low",
      dueDate: "2027-01-01",
    });
    const third = await create({ title: "Check Apple Pay fallback", priority: "medium" });
    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const owner = await fixture.openOwner();
    await owner.getByRole("tab", { name: "Tasks", exact: true }).click();
    const list = page.getByRole("region", { name: "Task groups" });
    const ownerList = owner.getByRole("region", { name: "Task groups" });
    const listIds = (scope: typeof list) =>
      scope
        .locator('[data-slot="task-row"]')
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-task-id")));
    await expect.poll(() => listIds(list)).toEqual([first.id, third.id, second.id]);
    await chooseOrdering(page, "Due date");
    await expect.poll(() => listIds(list)).toEqual([second.id, first.id, third.id]);
    await chooseOrdering(page, "Last updated");
    await expect.poll(() => listIds(list)).toEqual([third.id, second.id, first.id]);
    await chooseOrdering(page, "Created");
    await expect.poll(() => listIds(list)).toEqual([third.id, second.id, first.id]);
    await chooseOrdering(page, "Manual");
    await chooseOrdering(owner, "Manual");
    await expect.poll(() => listIds(list)).toEqual([third.id, second.id, first.id]);
    await list.getByRole("link", { name: new RegExp(first.title) }).focus();
    await page.keyboard.press("Alt+Shift+ArrowUp");
    await expect.poll(() => listIds(list)).toEqual([first.id, third.id, second.id]);
    await expect.poll(() => listIds(ownerList)).toEqual([first.id, third.id, second.id]);
    await page.keyboard.press(`${projectMod}+z`);
    await expect.poll(() => listIds(list)).toEqual([third.id, second.id, first.id]);
    await list.getByRole("button", { name: `More actions for ${third.identifier}` }).click();
    await page.getByRole("menuitem", { name: "Move to bottom" }).click();
    await expect.poll(() => listIds(list)).toEqual([second.id, first.id, third.id]);
    await page.locator('[data-slot="task-toast"]').getByRole("button", { name: /^Undo/ }).click();
    await expect.poll(() => listIds(list)).toEqual([third.id, second.id, first.id]);
    await page.getByRole("radio", { name: "Kanban" }).click();
    const board = page.getByRole("region", { name: "Task Kanban" });
    const planned = board.getByRole("region", { name: "Planned", exact: true });
    const cards = planned.getByRole("article");
    const titles = () => cards.getByRole("link").allTextContents();
    await expect.poll(titles).toEqual([third.title, second.title, first.title]);
    await chooseOrdering(page, "Priority");
    await expect.poll(titles).toEqual([first.title, third.title, second.title]);
    await chooseOrdering(page, "Due date");
    await expect.poll(titles).toEqual([second.title, first.title, third.title]);
    await chooseOrdering(page, "Last updated");
    await expect.poll(titles).toEqual([third.title, second.title, first.title]);
    await chooseOrdering(page, "Created");
    await expect.poll(titles).toEqual([third.title, second.title, first.title]);
    await chooseOrdering(page, "Manual");
    await orderingMenu(page);
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "display-board" },
      ["wide"],
    );
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await planned.getByRole("button", { name: `Move ${first.title}`, exact: true }).click();
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "move-menu" },
      ["wide"],
    );
    await page.getByRole("menuitem", { name: "Move to top" }).click();
    await expect.poll(titles).toEqual([first.title, third.title, second.title]);
    await expect.poll(() => listIds(ownerList)).toEqual([first.id, third.id, second.id]);
    await page.locator('[data-slot="task-toast"]').getByRole("button", { name: /^Undo/ }).click();
    await expect.poll(titles).toEqual([third.title, second.title, first.title]);
    await planned.getByRole("link", { name: new RegExp(third.title) }).focus();
    await page.keyboard.press("Alt+Shift+ArrowDown");
    await expect.poll(titles).toEqual([second.title, first.title, third.title]);
    await page.keyboard.press(`${projectMod}+z`);
    await expect.poll(titles).toEqual([third.title, second.title, first.title]);
    const fourth = await create({ title: "Audit CSV export", priority: "low" });
    await expect.poll(titles).toEqual([fourth.title, third.title, second.title, first.title]);
    await page.reload();
    await expect(page.getByRole("region", { name: "Task groups" })).toBeVisible();
    await expect
      .poll(() => listIds(page.getByRole("region", { name: "Task groups" })))
      .toEqual([fourth.id, third.id, second.id, first.id]);
  } finally {
    await fixture.dispose();
  }
}

test("Workspace Manual order, keyboard, menu and collaboration", async ({ browser }) => {
  test.setTimeout(160_000);
  await verifyManualOrder(browser, "web");
});

test("Workspace Manual order, keyboard, menu and collaboration in Electron @desktop", async ({
  browser,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Set SIGO_TEST_DESKTOP=1 to run Electron.");
  test.setTimeout(180_000);
  await verifyManualOrder(browser, "desktop");
});
