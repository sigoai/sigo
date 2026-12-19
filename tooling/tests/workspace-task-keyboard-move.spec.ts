import { expect, test, type Browser } from "@playwright/test";
import axe from "axe-core";

import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

async function verifyKeyboardMoves(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    for (const [title, statusId] of [
      ["Check Apple Pay fallback", "status_in_progress"],
      ["Fix Safari pay click", "status_in_progress"],
      ["Reconcile failed payouts", "status_in_review"],
      ["Remove the legacy coupon table", "status_in_review"],
    ]) {
      await fixture.client.mutate({
        type: CREATE_TASK_MUTATION,
        payload: { id: crypto.randomUUID(), title, statusId },
        mutationId: crypto.randomUUID(),
      });
    }
    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    await page.getByRole("radio", { name: "Kanban" }).click();
    await page.getByRole("button", { name: "Display", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Ordering/ }).hover();
    await page.getByRole("menuitemradio", { name: "Manual", exact: true }).click();
    const board = page.getByRole("region", { name: "Task Kanban" });
    const review = board.getByRole("region", { name: "In review", exact: true });
    const progress = board.getByRole("region", { name: "In progress", exact: true });
    const source = review.getByRole("link", { name: /Reconcile failed payouts/ });
    const destination = progress.getByRole("link", { name: /Reconcile failed payouts/ });
    const hint = page.locator('[data-slot="task-keyboard-hint"]');
    const live = board.locator('[aria-live="polite"]');
    await source.focus();
    await page.keyboard.press("Space");
    await expect(hint).toContainText("Position");
    await expect(live).toContainText("Picked up");
    await page.keyboard.press("ArrowLeft");
    await expect(live).toContainText("Moved to In progress, position 2 of 3");
    await page.keyboard.press("ArrowDown");
    await expect(live).toContainText("position 3 of 3");
    await page.keyboard.press("Escape");
    await expect(hint).toHaveCount(0);
    await expect(live).toContainText("Move canceled");
    await expect(source).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowLeft");
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "keyboard-lift" },
      ["wide"],
    );
    await page.evaluate(axe.source);
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const engine = Reflect.get(window, "axe") as typeof import("axe-core");
          // The intentionally dimmed drag origin is represented by the lifted card.
          return (
            await engine.run({
              include: ['[aria-label="Task Kanban"]'],
              exclude: ["[data-drag-ghost]"],
            })
          ).violations.map(({ id, nodes }) => ({ id, nodes: nodes.map(({ target }) => target) }));
        }),
      )
      .toEqual([]);
    await page.keyboard.press("Enter");
    await expect(destination).toBeFocused();
    await expect(source).toHaveCount(0);
    await expect(live).toContainText("Dropped");
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "keyboard-moved" },
      ["wide"],
      { includeTaskToast: true },
    );
    await progress.getByRole("button", { name: "Move Reconcile failed payouts" }).click();
    await page.getByRole("menuitem", { name: "Move to…" }).hover();
    const menu = page.getByRole("menu", { name: "Move to" });
    await expect(menu.getByRole("menuitem", { name: /In progress Current/ })).toBeDisabled();
    await expect(menu.getByRole("menuitem", { name: "Backlog", exact: true })).toBeEnabled();
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "move-menu" },
      ["wide"],
      { includeTaskToast: true },
    );
    await menu.getByRole("menuitem", { name: "In review", exact: true }).click();
    await expect(source).toBeVisible();
    await page.getByRole("radio", { name: "List" }).click();
    const list = page.getByRole("region", { name: "Task groups" });
    const link = list.getByRole("link", { name: /Reconcile failed payouts/ });
    await link.focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await expect(link).toHaveAccessibleName(/In progress/);
    await expect(link).toBeFocused();
    const row = list
      .locator('[data-slot="task-row"]')
      .filter({ has: page.getByRole("link", { name: /Reconcile failed payouts/ }) });
    await row.getByRole("button", { name: /More actions/ }).click();
    await page.getByRole("menuitem", { name: "Move to…" }).hover();
    await page
      .getByRole("menu", { name: "Move to" })
      .getByRole("menuitem", { name: "In review", exact: true })
      .click();
    await expect(link).toHaveAccessibleName(/In review/);
  } finally {
    await fixture.dispose();
  }
}

test("Task keyboard drag and Move to menu", async ({ browser }) => {
  test.setTimeout(180_000);
  await verifyKeyboardMoves(browser, "web");
});

test("Task keyboard drag and Move to menu in Electron @desktop", async ({ browser }) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Set SIGO_TEST_DESKTOP=1 to run Electron.");
  test.setTimeout(180_000);
  await verifyKeyboardMoves(browser, "desktop");
});
