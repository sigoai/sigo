import { expect, test, type Locator, type Page } from "@playwright/test";
import { z } from "zod";

import { LANES, requirePerfLane } from "./perf-lane.ts";
import { projectMod, startProjectAcceptance } from "./project-acceptance-fixture.ts";
import { workspacePageRow } from "./web-shell-page.ts";

async function beginDrag(page: Page, card: Locator) {
  await expect(page.locator("[data-dnd-overlay][data-dnd-dragging]")).toHaveCount(0);
  await card.scrollIntoViewIfNeeded();
  const bounds = await card.boundingBox();
  if (!bounds) throw new Error("Missing source card");
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 8, y, { steps: 4 });
  await expect(page.locator("[data-dnd-overlay][data-dnd-dragging]")).toBeVisible();
}

const cardSelector = "[data-task-board-card]";
const scrollSelector = '[data-slot="task-kanban-scroll"]';
const gapSelector = "[data-active-board-gap]";

for (const lane of LANES) {
  test(
    "Virtual Kanban supports reorder, edge scrolling, cross-column drag, and empty-space pan" +
      lane.tag,
    async ({ browser }, info) => {
      requirePerfLane(lane.perf);
      test.setTimeout(120_000);
      const fixture = await startProjectAcceptance(browser, "web", { bulkTasksHost: true });
      try {
        const response = await fixture.service.fetch("/__test/seed-tasks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId: fixture.workspace.id,
            count: 1000,
            ownerAccountIds: [fixture.owner.accountId, fixture.member.accountId],
          }),
        });
        expect(response.status).toBe(200);
        expect(z.object({ seeded: z.number() }).parse(await response.json()).seeded).toBe(1000);
        const page = await fixture.openMember();
        await page.setViewportSize({ width: 1100, height: 900 });
        if (lane.perf) await page.emulateMedia({ reducedMotion: "no-preference" });
        await workspacePageRow(page, "Tasks").click();
        await page.getByRole("radio", { name: "Kanban" }).click();
        await page.getByRole("button", { name: "Display", exact: true }).click();
        await page.getByRole("menuitem", { name: /^Ordering/ }).hover();
        await page
          .getByRole("menu", { name: /^Ordering/ })
          .getByRole("menuitemradio", { name: "Manual", exact: true })
          .click();
        const board = page.getByRole("region", { name: "Task Kanban" });
        const inProgress = board.getByRole("region", { name: "In progress", exact: true });
        const planned = board.getByRole("region", { name: "Planned", exact: true });
        await expect(inProgress.getByRole("heading")).toHaveText("In progress100");
        await expect(planned.getByRole("heading")).toHaveText("Planned200");
        const cards = inProgress.locator(cardSelector);
        await expect(cards.first()).toBeVisible();
        expect(await cards.count()).toBeLessThan(30);
        const firstId = await cards.first().getAttribute("data-task-id");
        const secondId = await cards.nth(1).getAttribute("data-task-id");
        const thirdId = await cards.nth(2).getAttribute("data-task-id");
        await beginDrag(page, cards.first().getByRole("link"));
        const third = await cards.nth(2).boundingBox();
        if (!third) throw new Error("Missing reorder destination");
        await page.mouse.move(third.x + third.width / 2, third.y + 4, { steps: 10 });
        await expect(inProgress.locator(gapSelector)).toBeVisible();
        await page.mouse.up();
        await expect
          .poll(() =>
            cards.evaluateAll((nodes) =>
              nodes.slice(0, 3).map((node) => node.getAttribute("data-task-id")),
            ),
          )
          .toEqual([secondId, firstId, thirdId]);

        // Hold near the vertical edge until tasks outside the initial virtual window mount.
        const scroll = inProgress.locator(".overflow-y-auto");
        const edge = await scroll.boundingBox();
        if (!edge) throw new Error("Missing column scroll bounds");
        const initialCount = await board.locator(cardSelector).count();
        await beginDrag(page, cards.first().getByRole("link"));
        const frames = lane.perf
          ? page.evaluate(
              () =>
                new Promise<number[]>((resolve) => {
                  const times: number[] = [];
                  const start = performance.now();
                  function frame(time: number) {
                    times.push(time);
                    if (time - start < 2500) requestAnimationFrame(frame);
                    else resolve(times);
                  }
                  requestAnimationFrame(frame);
                }),
            )
          : undefined;
        await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height - 8, { steps: 15 });
        await expect
          .poll(() => scroll.evaluate((node) => node.scrollTop), { timeout: 12_000 })
          .toBeGreaterThan(600);
        await expect(inProgress.locator(gapSelector)).toBeVisible();
        expect(await board.locator(cardSelector).count()).toBeLessThan(150);
        if (frames) {
          const sample = await frames;
          const intervals = sample.slice(1).map((time, index) => time - sample[index]!);
          const fps = (intervals.length * 1000) / (sample.at(-1)! - sample[0]!);
          await info.attach("1000-task-drag-frame-sample", {
            body: JSON.stringify(
              {
                fps,
                intervals,
                initialCount,
                mountedDuringDrag: await board.locator(cardSelector).count(),
                environment: fixture.environment,
              },
              null,
              2,
            ),
            contentType: "application/json",
          });
          expect(fps).toBeGreaterThanOrEqual(50);
        }
        // Leave the edge to freeze auto-scroll, then drop within the newly mounted window.
        await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
        const gap = inProgress.locator(gapSelector);
        await expect(gap).toBeVisible();
        const nextCard = await gap.evaluate((node) =>
          node.parentElement?.nextElementSibling
            ?.querySelector("[data-task-id]")
            ?.getAttribute("data-task-id"),
        );
        expect(nextCard).toBeTruthy();
        await page.mouse.up();
        await expect
          .poll(() =>
            cards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-task-id"))),
          )
          .toContain(secondId);
        await expect
          .poll(() =>
            cards.evaluateAll((nodes, id) => {
              const ids = nodes.map((node) => node.getAttribute("data-task-id"));
              return ids[ids.indexOf(id) + 1];
            }, secondId),
          )
          .toBe(nextCard);
        await page.keyboard.press(projectMod + "+z");
        await scroll.evaluate((node) => {
          node.scrollTop = 0;
        });
        await expect(cards.first()).toHaveAttribute("data-task-id", secondId!);

        // Move the same Task to another virtual column and inspect both counts and the insertion.
        await planned.scrollIntoViewIfNeeded();
        await inProgress.scrollIntoViewIfNeeded();
        const plannedBounds = await planned.boundingBox();
        if (!plannedBounds) throw new Error("Missing destination column");
        await beginDrag(page, cards.first().getByRole("link"));
        await page.mouse.move(plannedBounds.x + plannedBounds.width / 2, plannedBounds.y + 40, {
          steps: 14,
        });
        await expect(planned.locator(gapSelector)).toBeVisible();
        await page.mouse.up();
        await expect(planned.getByRole("heading")).toHaveText("Planned201");
        await expect(inProgress.getByRole("heading")).toHaveText("In progress99");
        await expect(planned.locator(cardSelector).first()).toHaveAttribute(
          "data-task-id",
          secondId!,
        );

        const horizontal = board.locator(scrollSelector);
        await horizontal.evaluate((node) => {
          node.scrollLeft = 0;
        });
        const bounds = await horizontal.boundingBox();
        const source = await inProgress.boundingBox();
        if (!bounds || !source) throw new Error("Missing pan surface");
        const x = Math.min(bounds.x + bounds.width - 15, source.x + source.width - 12);
        const y = source.y + 12;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - 180, y, { steps: 15 });
        await page.mouse.up();
        await expect.poll(() => horizontal.evaluate((node) => node.scrollLeft)).toBeGreaterThan(60);
        await expect(page.locator("[data-dnd-overlay][data-dnd-dragging]")).toHaveCount(0);
      } finally {
        await fixture.dispose();
      }
    },
  );
}
