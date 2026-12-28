import { loadavg } from "node:os";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { requirePerfLane } from "./perf-lane.ts";
import { startProjectAcceptance } from "./project-acceptance-fixture.ts";
import { workspacePageRow } from "./web-shell-page.ts";
import {
  inspectWorkspaceStorageInPage,
  measureStoredReplica,
} from "./workspace-task-acceptance-storage.ts";

// A Task with 1,000 comments among 10,000 Tasks and 50,000 comments (SIGO-1377): it opens from this
// device within 100 ms, and scrolling through it is smooth.

const DISCUSSION = 1_000;
/** The first one of the list. */
const TASK_NUMBER = 9_993;
const TARGET = "01950000-0000-7000-8000-000000000700";
const RUNS = 5;

interface Probe {
  start: number;
  page: number;
  comments: number;
  target: number;
}

const readProbe = (page: Page) =>
  page.evaluate(() => (window as unknown as { __discussion: Probe }).__discussion);

/** Notes the first frame that has the page, its comments, and the comment of a link. */
async function installProbe(page: Page) {
  await page.addInitScript((target) => {
    const probe: Probe = { start: 0, page: 0, comments: 0, target: 0 };
    Object.defineProperty(window, "__discussion", { value: probe });
    const note = () => {
      const now = performance.now();
      if (!probe.start && document.querySelector('[data-slot="workspaces-view"]'))
        probe.start = now;
      if (!probe.page && document.querySelector('[data-slot="task-detail-view"]')) probe.page = now;
      if (!probe.comments && document.querySelector('[data-slot="task-comment"]'))
        probe.comments = now;
      if (!probe.target && document.querySelector(`[data-comment-id="${target}"]`))
        probe.target = now;
    };
    new MutationObserver(note).observe(document, { childList: true, subtree: true });
  }, TARGET);
}

/** Its own comments, and the few it has from those spread over all Tasks. */
const allDrawn = (comments: Locator) =>
  expect.poll(() => comments.count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(DISCUSSION);

const median = (values: readonly number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? Infinity;

test("opens a Task with 1,000 comments from this device within 100 ms and scrolls it smoothly @perf", async ({
  browser,
}) => {
  requirePerfLane(true);
  test.setTimeout(300_000);
  const fixture = await startProjectAcceptance(browser, "web", { bulkTasksHost: true });
  try {
    const seeded = await fixture.service.fetch("/__test/seed-tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: fixture.workspace.id,
        count: 10_000,
        ownerAccountIds: [fixture.owner.accountId, fixture.member.accountId],
        comments: 50_000,
        discussion: DISCUSSION,
        discussionTask: TASK_NUMBER,
      }),
    });
    expect(seeded.status).toBe(200);

    const page = await fixture.openOwner();
    await installProbe(page);
    await workspacePageRow(page, "Tasks").click();
    await expect(page.locator('[data-slot="task-row"]').first()).toBeVisible({ timeout: 30_000 });
    const { syncDbNames } = await inspectWorkspaceStorageInPage(page, fixture.workspace.id);
    const replica = await measureStoredReplica(page, syncDbNames[0] ?? "");
    expect(replica.comments).toBe(50_000 + DISCUSSION);

    const comments = page.locator('[data-slot="task-comment"]');
    const link = new URL(page.url());
    link.searchParams.delete("tab");
    link.searchParams.set("task", `PAY-${String(TASK_NUMBER)}`);
    link.searchParams.set("taskComment", TARGET);
    const cold: number[] = [];
    const pages: number[] = [];
    for (let run = 0; run < RUNS; run += 1) {
      await page.goto("about:blank");
      await page.goto(link.href);
      await expect(page.locator(`[data-comment-id="${TARGET}"]`)).toBeInViewport();
      const probe = await readProbe(page);
      cold.push(Math.round(probe.target - probe.start));
      pages.push(Math.round(probe.page - probe.start));
      await allDrawn(comments);
      await expect(page.locator(`[data-comment-id="${TARGET}"]`)).toBeInViewport();
    }

    // From the list, with the replica in memory.
    const fromList: number[] = [];
    for (let run = 0; run < RUNS; run += 1) {
      await page
        .getByRole("navigation", { name: "Breadcrumb" })
        .getByRole("button", { name: "Payments" })
        .click();
      const row = page.getByRole("link", {
        name: `Benchmark payment workflow task #${String(TASK_NUMBER)}`,
      });
      await expect(row).toBeVisible();
      fromList.push(
        await row.evaluate(async (element: HTMLElement) => {
          const start = performance.now();
          element.click();
          while (!document.querySelector('[data-slot="task-comment"]'))
            await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
          return Math.round(performance.now() - start);
        }),
      );
      await allDrawn(comments);
    }

    const frames = await page
      .getByRole("region", { name: "Task", exact: true })
      .evaluate(async (scroller) => {
        const times: number[] = [];
        let last = await new Promise<number>(requestAnimationFrame);
        for (let step = 0; step < 240; step += 1) {
          scroller.scrollTop += 240;
          const now = await new Promise<number>(requestAnimationFrame);
          times.push(now - last);
          last = now;
        }
        const sorted = times.toSorted((a, b) => a - b);
        return {
          p95: Math.round(sorted[Math.floor(sorted.length * 0.95)] ?? 0),
          longest: Math.round(sorted.at(-1) ?? 0),
          scrolled: scroller.scrollTop,
        };
      });
    console.log(
      `[SIGO-1377] cold link ${cold.join(", ")} ms, its page ${pages.join(", ")} ms; from the list ${fromList.join(", ")} ms; frames ${JSON.stringify(frames)}; load ${loadavg()
        .map((value) => value.toFixed(1))
        .join(" ")}`,
    );
    expect(frames.scrolled).toBeGreaterThan(20_000);
    expect.soft(median(cold), "a link opens at its comment within 100 ms").toBeLessThanOrEqual(100);
    expect.soft(median(fromList), "the Task opens within 100 ms").toBeLessThanOrEqual(100);
    expect.soft(frames.p95, "scrolling keeps 30 frames a second").toBeLessThanOrEqual(34);
  } finally {
    await fixture.dispose();
  }
});
