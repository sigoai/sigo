import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

import { POST_COMMENT_MUTATION } from "../../contexts/comments/src/contract.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  createDocumentId,
} from "../../contexts/documents/src/contract.ts";
import {
  CREATE_MANY_TASKS_MUTATION,
  UPDATE_TASK_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { requirePerfLane } from "./perf-lane.ts";
import { startProjectAcceptance } from "./project-acceptance-fixture.ts";
import { expectStillWhileScrolling } from "./scroll-stillness.ts";
import { taskViewTab } from "./task-toolbar.ts";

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

/** The Task under the pointer. */
async function hoveredTask(list: Locator) {
  return list.locator('[data-slot="task-row"]:hover').getAttribute("data-task-id");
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
    const active = list.locator('[data-slot="task-row"][data-selected="true"]');
    await expectStillWhileScrolling(list, "[data-list-drag-row]");
    await expect
      .poll(async () => (await active.getAttribute("data-task-id")) === (await hoveredTask(list)))
      .toBe(true);
  });
});

test("scrolling Updates and a discussion keeps every row and comment in place", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const mei = createWorkspaceHttpClient({
      workspaceId: fixture.workspace.id,
      serviceOrigin: fixture.service.origin.origin,
      getToken: () => fixture.member.sessionToken,
    });
    const send = (type: string, payload: unknown) =>
      mei.mutate({ mutationId: crypto.randomUUID(), type, payload });
    // Mei hands them to Leen, so each is an update.
    await send(CREATE_MANY_TASKS_MUTATION, {
      tasks: Array.from({ length: 50 }, (_, index) => ({
        id: `handed-${index}`,
        title: `Handed over ${index}`,
        assignee: { kind: "member", accountId: fixture.owner.accountId },
      })),
    });
    const post = (index: number) =>
      send(POST_COMMENT_MUTATION, {
        id: `said-${index}`,
        subject: { kind: "task", id: "handed-0" },
        body: `Comment ${index}`,
      });
    for (let index = 0; index < 40; index += 1) await post(index);

    const page = await fixture.openOwner();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    await taskViewTab(page, "Updates, 50 new").click();
    const list = page.getByRole("region", { name: "Task groups" });
    await expectStillWhileScrolling(list, '[data-slot="task-row"]');
    await list.evaluate((element) => element.scrollTo(0, 0));

    // It opens at the first new comment, which it holds in view until the person scrolls.
    await list.getByRole("link", { name: /^PAY-1 / }).click();
    const task = page.getByRole("region", { name: "Task", exact: true });
    await expectStillWhileScrolling(task, "[data-comment-id]", {
      afterwards: async () => {
        await post(40);
        await expect(task.locator('[data-comment-id="said-40"]')).toBeAttached();
      },
    });
  } finally {
    await fixture.dispose();
  }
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

test("Kanban cards stay in place while their column scrolls, and animate when they move", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  await withTasks(browser, 200, async (page, fixture) => {
    await page.getByRole("radio", { name: "Kanban" }).click();
    const planned = page
      .getByRole("region", { name: "Task Kanban" })
      .getByRole("region", { name: "Todo", exact: true });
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
    await expectStillWhileScrolling(scroller, "[data-task-board-card]");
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

test("scrolling the Documents tree keeps every Document in place", async ({ browser }) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    for (let index = 10; index < 70; index += 1) {
      await fixture.client.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_DOCUMENT_MUTATION,
        payload: {
          id: createDocumentId(),
          title: `Runbook ${String(index)}`,
          sortKey: `a${String(index)}1`,
        },
      });
    }
    const page = await fixture.openOwner();
    await page.getByRole("tab", { name: "Documents", exact: true }).click();
    const tree = page.getByRole("tree", { name: "Document tree" });
    await expect(tree.getByRole("treeitem")).toHaveCount(60);
    await expectStillWhileScrolling(tree, '[role="treeitem"]');
  } finally {
    await fixture.dispose();
  }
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

test("Back restores the View and scroll position after a Task", async ({ browser }) => {
  await withTasks(browser, 200, async (page) => {
    const list = page.getByRole("region", { name: "Task groups" });
    const rows = list.locator('[data-slot="task-row"]');
    await expect(rows.first()).toBeVisible();
    await list.hover();
    await page.mouse.wheel(0, 1800);
    await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(1000);
    const before = await list.evaluate((element) => element.scrollTop);
    await rows.getByRole("link").nth(12).click();
    await expect(page).toHaveURL(/\/payments\/tasks\/PAY-/);
    await expect(page).not.toHaveURL(/view=/);
    await page.goBack();
    await expect(taskViewTab(page, "All tasks")).toHaveAttribute("aria-current", "page");
    await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(before);
  });
});
