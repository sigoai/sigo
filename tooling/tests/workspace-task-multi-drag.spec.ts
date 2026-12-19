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

async function setDisplay(page: Page, option: string, value: string) {
  await page.getByRole("button", { name: "Display", exact: true }).click();
  await page.getByRole("menuitem", { name: new RegExp("^" + option) }).hover();
  await page
    .getByRole("menu", { name: new RegExp("^" + option) })
    .getByRole("menuitemradio", { name: value, exact: true })
    .click();
}

async function verifyMultiDrag(
  browser: Browser,
  platform: ProjectPlatform,
  grouping: "Status" | "Owner",
) {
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
    const oldest = await create({
      title: "Reconcile failed payouts",
      statusId: "status_in_progress",
      ownerId: null,
    });
    const middle = await create({
      title: "Check Apple Pay fallback",
      ownerId: fixture.member.accountId,
    });
    const newest = await create({
      title: "Write the webhook contract",
      ownerId: fixture.member.accountId,
    });
    const existing = await create({
      title: "Audit CSV export",
      statusId: "status_backlog",
      ownerId: fixture.owner.accountId,
    });
    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    await page.getByRole("radio", { name: "Kanban" }).click();
    await setDisplay(page, "Ordering", "Manual");
    if (grouping === "Owner") {
      await page.getByRole("button", { name: "Display", exact: true }).click();
      await page.getByRole("menuitemradio", { name: "Owner", exact: true }).click();
    }
    const board = page.getByRole("region", { name: "Task Kanban" });
    const you = board.getByRole("region", {
      name: grouping === "Owner" ? "You" : "Planned",
      exact: true,
    });
    const unassigned = board.getByRole("region", {
      name: grouping === "Owner" ? "No owner" : "In progress",
      exact: true,
    });
    const target = board.getByRole("region", {
      name: grouping === "Owner" ? "Leen" : "Backlog",
      exact: true,
    });
    const card = (scope: typeof you, title: string) =>
      scope.getByRole("link", { name: new RegExp(title) });
    const titles = (scope: typeof you) =>
      scope.getByRole("article").getByRole("link").allTextContents();
    await expect.poll(() => titles(you)).toEqual([newest.title, middle.title]);
    await card(you, middle.title).focus();
    await page.keyboard.press("x");
    await card(you, newest.title).click({ modifiers: ["Shift"] });
    await card(unassigned, oldest.title).click({ modifiers: [projectMod] });
    await expect(page.getByRole("toolbar", { name: "Selected Tasks" })).toContainText("3 selected");

    await dragTaskPointer(page, card(you, middle.title), target);
    await expect(page.locator('[data-slot="task-board-drag-count"]')).toHaveText("3");
    const preview = grouping === "Owner" ? "Owner → Leen · 3 Tasks" : "Status → Backlog · 3 Tasks";
    await expect(target.getByText(preview, { exact: true })).toBeVisible();
    await expect(board.locator("[data-task-board-card].opacity-25")).toHaveCount(3);
    const gapHeight = await target
      .locator("[data-active-board-gap]")
      .evaluate((node) => node.getBoundingClientRect().height);
    const sourceHeight = await you
      .locator("[data-task-board-card]")
      .first()
      .evaluate((node) => node.getBoundingClientRect().height);
    expect(gapHeight).toBeGreaterThan(sourceHeight * 2);
    if (grouping === "Owner") {
      const gap = await target.locator("[data-active-board-gap]").boundingBox();
      if (!gap) throw new Error("Expected a visible landing gap");
      await page.mouse.move(gap.x + gap.width / 2, gap.y + sourceHeight / 2 + 8);
      await expect
        .poll(async () => {
          const overlay = await page.locator("[data-dnd-overlay]").boundingBox();
          if (!overlay) return false;
          const x = overlay.x + overlay.width / 2;
          const y = overlay.y + overlay.height / 2;
          return x >= gap.x && x <= gap.x + gap.width && y >= gap.y && y <= gap.y + gap.height;
        })
        .toBe(true);
      await captureProjectDesign(
        page,
        platform,
        "DeskTaskList",
        { tab: "tasks", state: "drag-multi" },
        ["wide"],
      );
    }
    await page.mouse.up();
    await expect
      .poll(() => titles(target))
      .toEqual([existing.title, newest.title, middle.title, oldest.title]);
    await expect.poll(() => titles(you)).toEqual([]);
    await expect.poll(() => titles(unassigned)).toEqual([]);
    await expect(page.locator('[data-slot="task-toast"]')).toContainText("3 Tasks moved");
    await page.keyboard.press(projectMod + "+z");
    await expect.poll(() => titles(you)).toEqual([newest.title, middle.title]);
    await expect.poll(() => titles(unassigned)).toEqual([oldest.title]);
    await expect.poll(() => titles(target)).toEqual([existing.title]);
    // Drag an unselected card while a selection exists. Only the grabbed Task moves.
    await dragTaskPointer(page, card(target, existing.title), you);
    await expect(page.locator('[data-slot="task-board-drag-count"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect.poll(() => titles(target)).toEqual([existing.title]);
    await dragTaskPointer(page, card(you, newest.title), target);
    await page.mouse.up();
    await expect
      .poll(() => titles(target))
      .toEqual([existing.title, newest.title, middle.title, oldest.title]);
    await page.locator('[data-slot="task-toast"]').getByRole("button", { name: /^Undo/ }).click();
    await expect.poll(() => titles(you)).toEqual([newest.title, middle.title]);
    await expect.poll(() => titles(unassigned)).toEqual([oldest.title]);
    await expect.poll(() => titles(target)).toEqual([existing.title]);
  } finally {
    await fixture.dispose();
  }
}

test("Multiple selected Tasks move across Status columns and undo together", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  await verifyMultiDrag(browser, "web", "Status");
});

test("Multiple selected Tasks move across Owner columns and undo together", async ({ browser }) => {
  test.setTimeout(120_000);
  await verifyMultiDrag(browser, "web", "Owner");
});

test("Multiple selected Tasks move across Owner columns and undo together @desktop", async ({
  browser,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Set SIGO_TEST_DESKTOP=1 to run Electron.");
  test.setTimeout(120_000);
  await verifyMultiDrag(browser, "desktop", "Owner");
});
