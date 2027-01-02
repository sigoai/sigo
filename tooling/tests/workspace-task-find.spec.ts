import { expect, test, type Page } from "@playwright/test";
import axe from "axe-core";

import {
  CREATE_TASK_MUTATION,
  CREATE_TASK_VIEW_MUTATION,
  DEFAULT_TASK_VIEW_DEFINITION,
} from "../../contexts/tasks/src/contract.ts";
import { requirePerfLane } from "./perf-lane.ts";
import { startProjectAcceptance } from "./project-acceptance-fixture.ts";
import { taskViewTab } from "./task-toolbar.ts";

// Find in view (Design Decision 0281) through the whole page: its key, its address and the way back from a Task.

const field = (page: Page) => page.getByRole("searchbox", { name: "Find in view" });
const rows = (page: Page) =>
  page.getByRole("region", { name: "Task groups" }).locator('[data-slot="task-row"]');
const cards = (page: Page) =>
  page.getByRole("region", { name: "Task Kanban" }).locator("[data-task-board-card]");
const findKey = (page: Page) => page.keyboard.press("ControlOrMeta+f");

/** The number of the active result, which the field names for a screen reader. */
async function activeNumber(page: Page) {
  const id = await field(page).getAttribute("aria-activedescendant");
  const text = await page.locator(`[id="${id ?? ""}"]`).evaluate((element) => {
    const task = element.closest("[data-task-id]") ?? element;
    return `${element.ariaLabel ?? ""} ${task.textContent}`;
  });
  return /PAY-\d+/.exec(text)?.[0] ?? "no number";
}

async function expectNoAxeProblems(page: Page) {
  await page.evaluate(axe.source);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const engine = Reflect.get(window, "axe") as typeof import("axe-core");
        const { violations } = await engine.run({
          include: ['[role="search"]', '[aria-label="Task groups"], [aria-label="Task Kanban"]'],
        });
        return violations.map(({ id }) => id);
      }),
    )
    .toEqual([]);
}

test("Find in view works with the keyboard alone in the List and the Kanban", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const mutate = (type: string, payload: Record<string, unknown>) =>
      fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
    await mutate("taskLabels.create", { id: "payouts", name: "Payouts", color: "label-green" });
    await mutate("taskLabels.create", { id: "bug", name: "Bug", color: "label-red" });
    for (const [title, statusId, labelIds, descriptionMarkdown] of [
      ["Send payout receipts", "status_in_progress", ["bug"], ""],
      ["Refund flow for partial captures", "status_in_progress", ["payouts"], ""],
      ["Reconcile failed payouts", "status_planned", ["payouts"], ""],
      ["Audit payout CSV export", "status_backlog", [], ""],
      ["Download the payout report", "status_accepted", [], ""],
      ["Rotate the keys", "status_planned", ["bug"], "The provider secret of each payout ends."],
      ["Write the launch note", "status_planned", [], ""],
      ["Archive old receipts", "status_accepted", [], ""],
    ] as const)
      await mutate(CREATE_TASK_MUTATION, {
        id: crypto.randomUUID(),
        title,
        statusId,
        labelIds,
        descriptionSource: "markdown",
        descriptionMarkdown,
      });
    const view = (id: string, name: string, definition: object, sortKey: string) =>
      mutate(CREATE_TASK_VIEW_MUTATION, {
        id,
        name,
        visibility: "workspace",
        definition: { ...DEFAULT_TASK_VIEW_DEFINITION, ...definition },
        sortKey,
      });
    await view(
      "bugs",
      "Open bugs",
      { filters: { labels: { any: ["bug"], all: [], none: [] } } },
      "V",
    );
    await view("board", "Board", { layout: "kanban" }, "X");

    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    await taskViewTab(page, "All tasks").click();
    await expect(rows(page)).toHaveCount(6);

    await test.step("the keyboard opens, types, moves, opens a Task, comes back and leaves", async () => {
      await findKey(page);
      await expect(field(page)).toBeFocused();
      const entries = await page.evaluate(() => history.length);
      await page.keyboard.type("payout");
      await expect(rows(page)).toHaveCount(5);
      await expect(page.getByText("5 of 8 Tasks")).toBeAttached();
      await expect(page).toHaveURL(/[?&]find=payout/);
      // Whoever gets the address looks in the same View.
      await expect(page).toHaveURL(/[?&]view=/);
      expect(await page.evaluate(() => history.length)).toBe(entries);
      await expectNoAxeProblems(page);

      const numbers = [await activeNumber(page)];
      for (let step = 1; step < 5; step += 1) {
        await page.keyboard.press("ArrowDown");
        await expect.poll(() => activeNumber(page)).not.toBe(numbers.at(-1));
        numbers.push(await activeNumber(page));
      }
      for (let step = 0; step < 2; step += 1) await page.keyboard.press("ArrowUp");
      await expect.poll(() => activeNumber(page)).toBe(numbers[2]);
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(new RegExp(`/tasks/${numbers[2] ?? ""}(?:$|\\?)`));
      await page.goBack();
      await expect(field(page)).toHaveValue("payout");
      await expect(rows(page)).toHaveCount(5);
      // The arrows go on from the Task that was opened.
      await expect.poll(() => activeNumber(page)).toBe(numbers[2]);
      await page.keyboard.press("ArrowDown");
      await expect.poll(() => activeNumber(page)).toBe(numbers[3]);

      // The breadcrumb leads back to the same place as Back.
      await page.keyboard.press("Enter");
      const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb" });
      await breadcrumb.getByRole("button").first().click();
      await expect(field(page)).toHaveValue("payout");

      await page.reload();
      await expect(field(page)).toHaveValue("payout");
      await expect(rows(page)).toHaveCount(5);
      await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);

      await expect(field(page)).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(field(page)).toHaveCount(0);
      await expect(rows(page)).toHaveCount(6);
      await expect(page).not.toHaveURL(/find=/);
    });

    await test.step("the line counts exactly what it then shows", async () => {
      await findKey(page);
      await page.keyboard.type("payout");
      await page.getByRole("button", { name: "1 more in descriptions" }).click();
      await expect(field(page)).toBeFocused();
      await expect(rows(page)).toHaveCount(6);
      await field(page).fill("provider secret");
      await expect(rows(page)).toHaveCount(1);
      await field(page).fill("stripe");
      await expect(page.getByText(/^No Tasks match/).last()).toBeVisible();
      await expect(page.getByRole("status", { name: "Find in view" })).toContainText(
        "No Tasks match",
      );

      // Past the button that closes the field and the rest of the toolbar.
      for (let tab = 0; tab < 6; tab += 1) await page.keyboard.press("Tab");
      await expect(page.getByRole("button", { name: "Search all Workspaces" })).toBeFocused();
      await page.keyboard.press("Enter");
      const palette = page.getByRole("dialog", { name: "Command palette" });
      await expect(palette.getByRole("combobox")).toHaveValue("stripe");
      // The first Escape of the palette clears it, the second one closes it.
      await page.keyboard.press("Escape");
      await expect(palette.getByRole("combobox")).toHaveValue("");
      await page.keyboard.press("Escape");
      await expect(palette).toHaveCount(0);
      await expect(field(page)).toBeFocused();
      await expect(field(page)).toHaveValue("stripe");

      await taskViewTab(page, "Open bugs").click();
      await expect(field(page)).toHaveCount(0);
      await expect(page).not.toHaveURL(/find=/);
      await findKey(page);
      await page.keyboard.type("payout");
      await expect(rows(page)).toHaveCount(1);
      await page.getByRole("button", { name: "4 more in All tasks" }).click();
      await expect(field(page)).toBeFocused();
      await expect(taskViewTab(page, "All tasks")).toHaveAttribute("aria-current", "page");
      await expect(field(page)).toHaveValue("payout");
      await expect(rows(page)).toHaveCount(5);
      await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
    });

    await test.step("the Kanban keeps its columns and has the same keys", async () => {
      await taskViewTab(page, "Board").click();
      const columns = page.getByRole("region", { name: "Task Kanban" }).getByRole("region");
      const places = () =>
        columns.evaluateAll((all) =>
          all.map((column) => [column.ariaLabel, Math.round(column.getBoundingClientRect().x)]),
        );
      await expect(cards(page)).toHaveCount(6);
      const before = await places();
      await findKey(page);
      await page.keyboard.type("payout");
      await expect(cards(page)).toHaveCount(4);
      expect(await places()).toEqual(before);
      await expectNoAxeProblems(page);

      await page.keyboard.press("ArrowDown");
      const opened = await activeNumber(page);
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(new RegExp(`/tasks/${opened}(?:$|\\?)`));
      await page.goBack();
      await expect(field(page)).toHaveValue("payout");
      await expect(cards(page)).toHaveCount(4);
      await page.getByRole("button", { name: "1 more in descriptions" }).click();
      await expect(field(page)).toBeFocused();
      await field(page).fill("stripe");
      await expect(cards(page)).toHaveCount(0);
      expect(await places()).toEqual(before);
      await page.keyboard.press("Escape");
      await expect(cards(page)).toHaveCount(6);
      expect(await places()).toEqual(before);
    });
  } finally {
    await fixture.dispose();
  }
});

test("each letter updates a List of 10,000 Tasks without a long wait @perf", async ({
  browser,
}) => {
  requirePerfLane(true);
  test.setTimeout(180_000);
  const fixture = await startProjectAcceptance(browser, "web", { bulkTasksHost: true });
  try {
    const seeded = await fixture.service.fetch("/__test/seed-tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: fixture.workspace.id,
        count: 10_000,
        ownerAccountIds: [fixture.owner.accountId],
      }),
    });
    expect(seeded.status).toBe(200);
    const page = await fixture.openOwner();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    await taskViewTab(page, "All tasks").click({ timeout: 30_000 });
    await expect(rows(page).first()).toBeVisible({ timeout: 30_000 });
    const session = await page.context().newCDPSession(page);
    await session.send("Performance.enable");
    const script = async () => {
      const { metrics } = await session.send("Performance.getMetrics");
      return (metrics.find(({ name }) => name === "ScriptDuration")?.value ?? 0) * 1000;
    };
    await findKey(page);
    await expect(field(page)).toBeFocused();
    // An arrow moves the result without a query.
    await page.keyboard.type("task");
    await expect(page).toHaveURL(/find=task/);
    const beforeArrows = await script();
    for (let step = 0; step < 10; step += 1) {
      await page.keyboard.press("ArrowDown");
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve))),
      );
    }
    const arrow = ((await script()) - beforeArrows) / 10;
    console.log(`script ms per arrow: ${arrow.toFixed(1)}`);
    test.info().annotations.push({ type: "script ms per arrow", description: arrow.toFixed(1) });
    // Words of the titles, a number, and words that only descriptions hold: those search the Tasks twice.
    for (const text of ["benchmark 99", "checkout retry"]) {
      const spent: string[] = [];
      let longest = 0;
      await field(page).fill("");
      for (const letter of text) {
        const before = await script();
        await page.keyboard.press(letter === " " ? "Space" : letter);
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve))),
        );
        const ms = (await script()) - before;
        longest = Math.max(longest, ms);
        spent.push(`${letter} ${ms.toFixed(1)}`);
      }
      await expect(page).toHaveURL(new RegExp(`find=${text.replace(" ", "\\+")}`));
      console.log(`script ms per letter: ${spent.join(", ")}`);
      test.info().annotations.push({ type: "script ms per letter", description: spent.join(", ") });
      // All script of a letter: the query, which has its own limit of 50 ms in contexts/tasks, and the render.
      expect(longest).toBeLessThanOrEqual(100);
    }
  } finally {
    await fixture.dispose();
  }
});
