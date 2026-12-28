import { expect, test, type Locator, type Page } from "@playwright/test";

import { startProjectAcceptance } from "./project-acceptance-fixture.ts";
import { workspacePageRow } from "./web-shell-page.ts";

// Text is drawn at the size its token says, and the rows and columns that hold it follow the browser's font size
// (design decision 0217). The numbers here are those of docs/design/rules/text.md, not read from the tokens.

const identifier = /^[A-Z]+-\d+$/;

const fontSize = (locator: Locator) =>
  locator.first().evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));

/** The space between each row and the next; rows overlap when it is negative. */
const rowGaps = (page: Page) =>
  page.locator("[data-list-drag-row]").evaluateAll((rows) => {
    const boxes = rows
      .map((row) => row.getBoundingClientRect())
      .toSorted((left, right) => left.top - right.top);
    return boxes.slice(1).map((box, index) => {
      const before = boxes[index];
      return before ? box.top - before.bottom : 0;
    });
  });

async function expectSizes(page: Page, scale: number) {
  await page.getByRole("radio", { name: "List" }).click();
  const list = page.getByRole("region", { name: "Task groups" });
  const row = list.locator('[data-slot="task-row"]').first();
  await expect(row).toBeVisible();
  await expect.poll(() => fontSize(row.getByRole("link"))).toBe(14 * scale);
  expect(await fontSize(row.getByText(identifier))).toBe(12 * scale);
  await expect
    .poll(async () => Math.min(...(await rowGaps(page))), { message: "Rows do not overlap" })
    .toBeGreaterThanOrEqual(-0.5);
  await expect
    .poll(async () => (await row.boundingBox())?.height, { message: "A row grows with its text" })
    .toBeCloseTo(36 * scale, 0);

  await page.getByRole("radio", { name: "Kanban" }).click();
  const board = page.getByRole("region", { name: "Task Kanban" });
  const column = board.getByRole("region", { name: "Planned", exact: true });
  const card = column.locator("[data-task-board-card]").first();
  await expect(card).toBeVisible();
  expect(await fontSize(card.getByRole("link"))).toBe(13 * scale);
  expect(await fontSize(card.getByText(identifier))).toBe(12 * scale);
  expect((await column.boundingBox())?.width).toBe(320 * scale);
}

test("Task text has the sizes of the design, and follows the browser's font size", async ({
  browser,
}) => {
  const fixture = await startProjectAcceptance(browser, "web", { bulkTasksHost: true });
  try {
    const seeded = await fixture.service.fetch("/__test/seed-tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspaceId: fixture.workspace.id,
        count: 60,
        ownerAccountIds: [fixture.owner.accountId],
      }),
    });
    expect(seeded.status).toBe(200);
    const page = await fixture.openMember();
    await page.setViewportSize({ width: 1440, height: 900 });
    await workspacePageRow(page, "Tasks").click();
    expect(await fontSize(page.locator("html"))).toBe(16);
    await expectSizes(page, 1);

    // What a browser font size of 20px gives the root, while the lists are open.
    await page.addStyleTag({ content: "html { font-size: 125%; }" });
    await expectSizes(page, 1.25);
  } finally {
    await fixture.dispose();
  }
});
