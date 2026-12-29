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
import { dragTaskPointer } from "./task-pointer-drag.ts";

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
    await page.getByRole("menuitem", { name: "Move to…" }).hover();
    await page.getByRole("menuitem", { name: /^Move to bottom/ }).click();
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
    await page.getByRole("menuitem", { name: "Move to…" }).hover();
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "move-menu" },
      ["wide"],
    );
    await page.getByRole("menuitem", { name: /^Move to top/ }).click();
    await expect.poll(titles).toEqual([first.title, third.title, second.title]);
    await expect.poll(() => listIds(ownerList)).toEqual([first.id, third.id, second.id]);
    await page.locator('[data-slot="task-toast"]').getByRole("button", { name: /^Undo/ }).click();
    await expect.poll(titles).toEqual([third.title, second.title, first.title]);
    await planned.getByRole("link", { name: new RegExp(third.title) }).focus();
    await page.keyboard.press("Alt+Shift+ArrowDown");
    await expect.poll(titles).toEqual([second.title, first.title, third.title]);
    await page.keyboard.press(`${projectMod}+z`);
    await expect.poll(titles).toEqual([third.title, second.title, first.title]);
    await planned.getByRole("link", { name: new RegExp(third.title) }).focus();
    await page.keyboard.press("x");
    await planned.getByRole("link", { name: new RegExp(first.title) }).focus();
    await page.keyboard.press("x");
    await page.keyboard.press("Alt+Shift+ArrowUp");
    await expect.poll(titles).toEqual([third.title, first.title, second.title]);
    await expect.poll(() => listIds(ownerList)).toEqual([third.id, first.id, second.id]);
    await page.keyboard.press(`${projectMod}+z`);
    await expect.poll(titles).toEqual([third.title, second.title, first.title]);
    await planned.getByRole("link", { name: new RegExp(third.title) }).focus();
    await page.keyboard.press("x");
    await planned.getByRole("link", { name: new RegExp(first.title) }).focus();
    await page.keyboard.press("x");
    await dragTaskPointer(
      page,
      planned.getByRole("link", { name: new RegExp(first.title) }),
      cards.filter({ hasText: third.title }),
      "top",
    );
    await page.mouse.up();
    await expect.poll(titles).toEqual([first.title, third.title, second.title]);
    await expect.poll(() => listIds(ownerList)).toEqual([first.id, third.id, second.id]);
    await page.keyboard.press(`${projectMod}+z`);
    await expect.poll(titles).toEqual([third.title, second.title, first.title]);
    const backlog = board.getByRole("region", { name: "Backlog", exact: true });
    await dragTaskPointer(
      page,
      planned.getByRole("link", { name: new RegExp(first.title) }),
      backlog,
    );
    await expect(backlog.getByText("Status → Backlog", { exact: true })).toBeVisible();
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "drag-manual" },
      ["wide"],
      { includeTaskToast: true },
    );
    await page.mouse.up();
    await expect(backlog).toContainText(first.title);
    await page.locator('[data-slot="task-toast"]').getByRole("button", { name: /^Undo/ }).click();
    await expect.poll(titles).toEqual([third.title, second.title, first.title]);
    await chooseOrdering(page, "Priority");
    await dragTaskPointer(
      page,
      planned.getByRole("link", { name: new RegExp(first.title) }),
      cards.filter({ hasText: second.title }),
    );
    await expect(planned.getByText("Sorted by Priority", { exact: true })).toBeVisible();
    await page.mouse.up();
    await expect.poll(titles).toEqual([first.title, third.title, second.title]);
    await dragTaskPointer(
      page,
      planned.getByRole("link", { name: new RegExp(first.title) }),
      backlog,
    );
    await expect(planned.getByText("Sorted by Priority", { exact: true })).toBeVisible();
    await expect(backlog.getByText("Placed by Priority", { exact: true })).toBeVisible();
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "drag-sorted" },
      ["wide"],
      { includeTaskToast: true },
    );
    await page.mouse.up();
    await expect(backlog).toContainText(first.title);
    await page.keyboard.press(`${projectMod}+z`);
    await expect.poll(titles).toEqual([first.title, third.title, second.title]);
    await chooseOrdering(page, "Manual");
    const accepted = board.getByRole("button", { name: /Accepted.*show column/ });
    await dragTaskPointer(
      page,
      planned.getByRole("link", { name: new RegExp(first.title) }),
      accepted,
    );
    await page.mouse.up();
    await expect(accepted).toContainText("1");
    await page.locator('[data-slot="task-toast"]').getByRole("button", { name: /^Undo/ }).click();
    await expect.poll(titles).toEqual([third.title, second.title, first.title]);
    if (platform === "web") {
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
        const from = await planned
          .getByRole("link", { name: new RegExp(first.title) })
          .boundingBox();
        const to = await backlog.boundingBox();
        if (!from || !to) throw new Error("Expected visible touch endpoints");
        const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
        await expect(page.locator("[data-dnd-overlay] article")).toBeVisible();
        const end = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
        for (let step = 1; step <= 8; step += 1) {
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [
              {
                x: start.x + ((end.x - start.x) * step) / 8,
                y: start.y + ((end.y - start.y) * step) / 8,
              },
            ],
          });
        }
        await expect(backlog.getByText("Status → Backlog", { exact: true })).toBeVisible();
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await expect(backlog).toContainText(first.title);
        await page
          .locator('[data-slot="task-toast"]')
          .getByRole("button", { name: /^Undo/ })
          .click();
        await expect.poll(titles).toEqual([third.title, second.title, first.title]);
        await page.setViewportSize({ width: 1100, height: 900 });
        const scroller = board.locator('[data-slot="task-kanban-scroll"]');
        const card = await planned
          .getByRole("link", { name: new RegExp(first.title) })
          .boundingBox();
        if (!card) throw new Error("Expected visible card for swipe");
        const swipe = { x: card.x + card.width / 2, y: card.y + card.height / 2 };
        // A finger that rests 250 ms picks the card up, and a machine that draws slowly can rest that
        // long. Page timers stand still during the swipe, then run: the card must stay down.
        await page.clock.install();
        await page.clock.pauseAt(Date.now() + 1_000);
        // Not Input.synthesizeScrollGesture: on the Linux runner the page got no touchmove from it.
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [swipe] });
        // The finger stays down until the board moves: a busy browser drops a swipe that ends at once.
        let distance = 0;
        await expect
          .poll(async () => {
            distance = Math.min(distance + 25, 150);
            await cdp.send("Input.dispatchTouchEvent", {
              type: "touchMove",
              touchPoints: [{ x: swipe.x - distance, y: swipe.y }],
            });
            return scroller.evaluate((node) => node.scrollLeft);
          })
          .toBeGreaterThan(0);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.clock.runFor(300);
        await page.clock.resume();
        await expect(page.locator("[data-dnd-overlay] article")).toHaveCount(0);
        await scroller.evaluate((node) => {
          node.scrollLeft = 0;
        });
      } finally {
        await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
        await cdp.detach();
      }
      const scroller = board.locator('[data-slot="task-kanban-scroll"]');
      const from = await planned.getByRole("link", { name: new RegExp(first.title) }).boundingBox();
      const scrollBounds = await scroller.boundingBox();
      if (!from || !scrollBounds) throw new Error("Expected visible board for auto-scroll");
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        scrollBounds.x + scrollBounds.width - 8,
        scrollBounds.y + scrollBounds.height / 2,
        { steps: 16 },
      );
      await expect.poll(() => scroller.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect.poll(titles).toEqual([third.title, second.title, first.title]);
    }
    const fourth = await create({ title: "Audit CSV export", priority: "low" });
    await expect.poll(titles).toEqual([fourth.title, third.title, second.title, first.title]);
    const guest = await fixture.openGuest();
    await guest.getByRole("tab", { name: "Tasks", exact: true }).click();
    await guest.getByRole("radio", { name: "Kanban" }).click();
    const guestBoard = guest.getByRole("region", { name: "Task Kanban" });
    const guestCard = guestBoard.getByRole("link", { name: new RegExp(first.title) });
    await dragTaskPointer(
      guest,
      guestCard,
      guestBoard.getByRole("region", { name: "Backlog", exact: true }),
    );
    await guest.mouse.up();
    await expect(guestBoard.getByRole("region", { name: "Planned", exact: true })).toContainText(
      first.title,
    );
    await guestCard.click();
    await expect(guest.getByRole("heading", { name: first.title, exact: true })).toBeVisible();
    if (platform === "web") {
      await page.context().setOffline(true);
      await expect(page.locator('[data-slot="workspace-offline-status"]')).toBeVisible();
      await dragTaskPointer(
        page,
        planned.getByRole("link", { name: new RegExp(first.title) }),
        backlog,
      );
      await page.mouse.up();
      await expect(backlog).toContainText(first.title);
      await fixture.demoteMember();
      await page.context().setOffline(false);
      const toast = page.locator('[data-slot="task-toast"]');
      await expect(toast).toContainText("Task moved back");
      await expect(toast).toContainText("Guests can view Tasks but cannot edit them.");
      await expect(planned).toContainText(first.title);
    }
    // The list opens in the layout it was left in.
    await page.reload();
    await expect(page.getByRole("region", { name: "Task Kanban" })).toBeVisible();
    await page.getByRole("radio", { name: "List" }).click();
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
