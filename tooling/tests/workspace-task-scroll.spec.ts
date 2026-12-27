import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

import { UPDATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { requirePerfLane } from "./perf-lane.ts";
import { startProjectAcceptance } from "./project-acceptance-fixture.ts";
import { taskViewTab } from "./task-toolbar.ts";

// Scrolling a Task view moves the content and nothing else. The other specs run with reduced motion, which skips layout
// animations, so this test turns motion on: a layout animation that mistakes scrolling for a move shows only then.

type Fixture = Awaited<ReturnType<typeof startProjectAcceptance>>;

async function openTasks(fixture: Fixture, count: number) {
  const seeded = await fixture.service.fetch("/__test/seed-tasks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      workspaceId: fixture.workspace.id,
      count,
      ownerAccountIds: [fixture.owner.accountId],
    }),
  });
  expect(seeded.status).toBe(200);
  const page = await fixture.openOwner();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await taskViewTab(page, "All tasks").click({ timeout: 30_000 });
  return page;
}

/** Counts layout animations of Kanban cards from now on. */
async function watchCardAnimations(page: Page) {
  const counter = await page.evaluateHandle(() => {
    const state = { count: 0 };
    const original = Element.prototype.animate;
    Element.prototype.animate = function animate(...args) {
      if (this.matches("[data-task-board-card]")) state.count += 1;
      return original.apply(this, args);
    };
    return state;
  });
  return () => counter.evaluate(({ count }) => count);
}

/** Records how far any List row is drawn from its place in the content, frame by frame. */
async function watchRowDisplacement(list: Locator) {
  const recorder = await list.evaluateHandle((section) => {
    const state = { frames: 0, worst: 0 };
    const sample = () => {
      const canvas = section.querySelector("[data-task-list-canvas]");
      const origin = canvas?.getBoundingClientRect().top ?? 0;
      for (const row of section.querySelectorAll<HTMLElement>("[data-list-drag-row]")) {
        const drawn = row.getBoundingClientRect().top - origin;
        state.worst = Math.max(state.worst, Math.abs(drawn - parseFloat(row.style.top)));
      }
      state.frames += 1;
      if (section.isConnected) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    return state;
  });
  return () => recorder.evaluate(({ frames, worst }) => ({ frames, worst }));
}

/** The Task under the pointer. */
async function hoveredTask(list: Locator) {
  return list.locator('[data-slot="task-row"]:hover').getAttribute("data-task-id");
}

/** Turns the mouse wheel over `target` and waits until the scroller has moved. */
async function wheel(page: Page, target: Locator, scroller: Locator, deltaY: number) {
  const before = await scroller.evaluate((element) => element.scrollTop);
  const bounds = await target.boundingBox();
  if (!bounds) throw new Error("Nothing to scroll over");
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  for (let step = 0; step < 12; step += 1) await page.mouse.wheel(0, deltaY / 12);
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(before + 100);
}

async function withTasks(
  browser: Browser,
  count: number,
  run: (page: Page, fixture: Fixture) => Promise<void>,
) {
  const fixture = await startProjectAcceptance(browser, "web", { bulkTasksHost: true });
  try {
    await run(await openTasks(fixture, count), fixture);
  } finally {
    await fixture.dispose();
  }
}

test("scrolling the List keeps every row in place and the row under the pointer active", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  await withTasks(browser, 200, async (page) => {
    const list = page.getByRole("region", { name: "Task groups" });
    const rows = list.locator('[data-slot="task-row"]');
    const active = list.locator('[data-slot="task-row"][data-selected="true"]');
    await expect(rows.first()).toBeVisible();
    const displacement = await watchRowDisplacement(list);
    await wheel(page, rows.nth(8), list, 480);
    await expect
      .poll(async () => (await active.getAttribute("data-task-id")) === (await hoveredTask(list)))
      .toBe(true);
    const { frames, worst } = await displacement();
    expect(frames).toBeGreaterThan(5);
    expect(worst).toBeLessThan(1);
  });
});

test("keyboard navigation keeps the active row when it scrolls the List under a resting pointer", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  await withTasks(browser, 200, async (page) => {
    const list = page.getByRole("region", { name: "Task groups" });
    const rows = list.locator('[data-slot="task-row"]');
    const active = list.locator('[data-slot="task-row"][data-selected="true"]');
    await expect(rows.first()).toBeVisible();
    const start = (await rows.nth(4).getAttribute("data-task-id")) ?? "";
    await rows.nth(4).hover();
    await expect(active).toHaveAttribute("data-task-id", start);
    for (let step = 0; step < 30; step += 1) await page.keyboard.press("j");
    await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
    // Chromium reports the row that scrolled under the pointer a few frames later.
    await expect.poll(() => hoveredTask(list)).not.toBe(start);
    await expect(active).toBeInViewport();
    for (let step = 0; step < 30; step += 1) await page.keyboard.press("k");
    await expect(active).toHaveAttribute("data-task-id", start);
  });
});

test("Kanban cards animate when they move, not when the column has scrolled", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  await withTasks(browser, 200, async (page, fixture) => {
    await page.getByRole("radio", { name: "Kanban" }).click();
    const planned = page
      .getByRole("region", { name: "Task Kanban" })
      .getByRole("region", { name: "Planned", exact: true });
    const cards = planned.locator("[data-task-board-card]");
    await expect(cards.first()).toBeVisible();
    const scroller = cards
      .first()
      .locator("xpath=ancestor::*[contains(@class,'overflow-y-auto')][1]");
    // The Priority order also sorts by the last update, so there a new title moves its card.
    await page.getByRole("button", { name: "Display", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Ordering/ }).hover();
    await page
      .getByRole("menu", { name: /^Ordering/ })
      .getByRole("menuitemradio", { name: "Manual", exact: true })
      .click();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await wheel(page, cards.nth(2), scroller, 480);
    const animations = await watchCardAnimations(page);
    const visible = await cards.nth(2).getAttribute("data-task-id");
    const title =
      (await cards
        .nth(2)
        .getByText(/^Benchmark/)
        .textContent()) ?? "";
    const renamed = title.replace("Benchmark", "benchmarK");

    // A title of the same width renders the board and leaves every card where it is.
    await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: UPDATE_TASK_MUTATION,
      payload: { id: visible, title: renamed },
    });
    await expect(planned.getByText(renamed, { exact: true })).toBeVisible();
    expect(await animations()).toBe(0);

    await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: UPDATE_TASK_MUTATION,
      payload: { id: visible, statusId: "status_in_progress" },
    });
    await expect(planned.getByText(renamed, { exact: true })).toHaveCount(0);
    expect(await animations()).toBeGreaterThan(0);
  });
});

test("scrolling 10,000 Tasks costs at most 4 ms of script for each row that scrolls past @perf", async ({
  browser,
}) => {
  requirePerfLane(true);
  test.setTimeout(180_000);
  const fixture = await startProjectAcceptance(browser, "web", { bulkTasksHost: true });
  try {
    const page = await openTasks(fixture, 10_000);
    const list = page.getByRole("region", { name: "Task groups" });
    await expect(list.locator('[data-slot="task-row"]').first()).toBeVisible({ timeout: 30_000 });
    const session = await page.context().newCDPSession(page);
    await session.send("Performance.enable");
    const script = async () => {
      const { metrics } = await session.send("Performance.getMetrics");
      return (metrics.find(({ name }) => name === "ScriptDuration")?.value ?? 0) * 1000;
    };
    /** Scrolls one row a frame, as a slow wheel does, and returns the script time for each. */
    const scrollRows = async (rows: number) => {
      const before = await script();
      await list.evaluate(
        (element, count) =>
          new Promise<void>((resolve) => {
            let left = count;
            const step = () => {
              element.scrollTop += 36;
              left -= 1;
              if (left > 0) requestAnimationFrame(step);
              else requestAnimationFrame(() => resolve());
            };
            requestAnimationFrame(step);
          }),
        rows,
      );
      return ((await script()) - before) / rows;
    };
    await scrollRows(60);
    const runs = [await scrollRows(120), await scrollRows(120), await scrollRows(120)];
    const median = [...runs].sort((a, b) => a - b)[1] ?? Infinity;
    test.info().annotations.push({ type: "script ms per row", description: runs.join(", ") });
    console.log(`script ms per row: ${runs.map((run) => run.toFixed(2)).join(", ")}`);
    expect(median).toBeLessThanOrEqual(4);
  } finally {
    await fixture.dispose();
  }
});
