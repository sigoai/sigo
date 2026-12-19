import { expect, test, type Browser } from "@playwright/test";

import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";
import { dragTaskPointer } from "./task-pointer-drag.ts";

async function verifySwimlanes(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const title = "Fix Safari pay click";
    const createTask = (payload: Record<string, unknown>) =>
      fixture.client.mutate({
        type: CREATE_TASK_MUTATION,
        payload: { id: crypto.randomUUID(), ...payload },
        mutationId: crypto.randomUUID(),
      });
    await createTask({ title, priority: "high", statusId: "status_planned" });
    await createTask({
      title: "Reconcile payouts",
      priority: "urgent",
      statusId: "status_planned",
    });
    for (const name of [
      "Check receipts",
      "Review payment rates",
      "Update payment docs",
      "Review refunds",
    ]) {
      await createTask({ title: name, priority: "low", statusId: "status_planned" });
    }
    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    await page.getByRole("radio", { name: "Kanban" }).click();
    const display = page.getByRole("button", { name: "Display", exact: true });
    await display.click();
    await page.getByRole("menuitem", { name: /^Swimlanes/ }).hover();
    const laneMenu = page.getByRole("menu", { name: "Swimlanes" });
    await expect(
      laneMenu.getByRole("menuitemradio", { name: "Status", exact: true }),
    ).toBeDisabled();
    await laneMenu.getByRole("menuitemradio", { name: "Priority", exact: true }).click();
    await display.click();
    await expect(page.getByRole("menuitemradio", { name: "Priority", exact: true })).toBeDisabled();
    await page.getByRole("menuitem", { name: /^Ordering/ }).hover();
    await page.getByRole("menuitemradio", { name: "Manual", exact: true }).click();

    const board = page.getByRole("region", { name: "Task Kanban" });
    const cell = (name: string) => board.getByRole("region", { name, exact: true });
    const card = (name: string) => cell(name).getByRole("link", { name: new RegExp(title) });
    const undo = () =>
      page.locator('[data-slot="task-toast"]').getByRole("button", { name: /^Undo/ }).click();
    const high = cell("High").getByRole("heading").getByRole("button");
    await expect(card("High, Planned")).toBeVisible();
    await high.click();
    await expect(high).toHaveAttribute("aria-expanded", "false");
    await expect(cell("High, Planned")).toHaveCount(0);
    await high.click();
    await expect(card("High, Planned")).toBeVisible();

    const headers = board.locator('[data-slot="swimlane-column-headers"]');
    const scroller = board.locator('[data-slot="task-kanban-scroll"]');
    const top = (await headers.boundingBox())?.y;
    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect.poll(async () => (await headers.boundingBox())?.y).toBe(top);
    await scroller.evaluate((element) => {
      element.scrollTop = 0;
    });

    const collapsed = board.getByRole("button", { name: "Urgent, Accepted, show column" });
    await dragTaskPointer(page, card("High, Planned"), collapsed);
    await expect(collapsed).toHaveAccessibleDescription(/Status.*Accepted.*Priority.*Urgent/);
    await expect(page.getByRole("status").filter({ hasText: "Status → Accepted" })).toContainText(
      "Priority → Urgent",
    );
    await page.mouse.up();
    await expect(collapsed).toContainText("1");
    await undo();
    await expect(card("High, Planned")).toBeVisible();

    await dragTaskPointer(page, card("High, Planned"), cell("Urgent, In progress"));
    await expect(
      cell("Urgent, In progress").getByText("Status → In progress", { exact: true }),
    ).toBeVisible();
    await expect(
      cell("Urgent, In progress").getByText("Priority → Urgent", { exact: true }),
    ).toBeVisible();
    const gap = await cell("Urgent, In progress").locator("[data-active-board-gap]").boundingBox();
    if (!gap) throw new Error("The Manual landing gap is missing.");
    await page.mouse.move(gap.x + gap.width / 2, gap.y + gap.height - 4, { steps: 4 });
    await captureProjectDesign(page, platform, "DeskTaskList", {
      tab: "tasks",
      state: "swimlanes",
      width: "wide",
    });
    await page.mouse.up();
    await expect(card("Urgent, In progress")).toBeVisible();
    await expect(card("High, Planned")).toHaveCount(0);
    await undo();
    await expect(card("High, Planned")).toBeVisible();
    await expect(card("Urgent, In progress")).toHaveCount(0);

    await card("High, Planned").focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowUp");
    await expect(
      cell("Urgent, Planned").getByText("Priority → Urgent", { exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(card("Urgent, Planned")).toBeFocused();
    await undo();
    await expect(card("High, Planned")).toBeVisible();

    await display.click();
    await page.getByRole("menuitem", { name: /^Swimlanes/ }).hover();
    await laneMenu.getByRole("menuitemradio", { name: "None", exact: true }).click();
    await expect(board.getByRole("region", { name: "Planned", exact: true })).toContainText(title);
    await expect(headers).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
}

test("Kanban swimlanes move across two dimensions and undo atomically", async ({ browser }) => {
  test.setTimeout(180_000);
  await verifySwimlanes(browser, "web");
});

test("Kanban swimlanes move across two dimensions and undo atomically in Electron @desktop", async ({
  browser,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Set SIGO_TEST_DESKTOP=1 to run Electron.");
  test.setTimeout(180_000);
  await verifySwimlanes(browser, "desktop");
});
