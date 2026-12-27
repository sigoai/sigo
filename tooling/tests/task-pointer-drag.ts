import { expect, type Locator, type Page } from "@playwright/test";

/** Where the pointer waits for the board to scroll, or null when the middle of the target is in view. */
function boardEdge(target: Locator): Promise<number | null> {
  return target.evaluate((node) => {
    const board = node.closest('[data-slot="task-kanban-scroll"]')?.getBoundingClientRect();
    if (!board) return null;
    const { left, width } = node.getBoundingClientRect();
    const middle = left + width / 2;
    // Dragging scrolls while the pointer is near an edge, so the target must be well inside it.
    if (middle > board.right - 100) return board.right - 8;
    if (middle < board.left + 100) return board.left + 8;
    return null;
  });
}

export async function dragTaskPointer(
  page: Page,
  source: Locator,
  target: Locator,
  edge: "center" | "top" = "center",
) {
  await expect(source).toBeVisible();
  await target.scrollIntoViewIfNeeded();
  await source.scrollIntoViewIfNeeded();
  const start = await source.boundingBox();
  if (!start) throw new Error("The drag source is missing");
  const x = start.x + start.width / 2;
  const y = start.y + start.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 8, y, { steps: 4 });
  // Columns do not all fit in a window: carry the card to the edge, as a person does.
  const wait = await boardEdge(target);
  if (wait !== null) {
    await page.mouse.move(wait, y, { steps: 10 });
    await expect.poll(() => boardEdge(target), { intervals: [50] }).toBeNull();
  }
  const end = await target.boundingBox();
  if (!end) throw new Error("The drag target is missing");
  await page.mouse.move(end.x + end.width / 2, end.y + (edge === "top" ? 10 : end.height / 2), {
    steps: 15,
  });
}
