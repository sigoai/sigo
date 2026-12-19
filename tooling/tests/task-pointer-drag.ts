import { expect, type Locator, type Page } from "@playwright/test";

export async function dragTaskPointer(
  page: Page,
  source: Locator,
  target: Locator,
  edge: "center" | "top" = "center",
) {
  await expect(source).toBeVisible();
  await target.scrollIntoViewIfNeeded();
  const start = await source.boundingBox();
  const end = await target.boundingBox();
  if (!start || !end) throw new Error("A drag endpoint is missing");
  const x = start.x + start.width / 2;
  const y = start.y + start.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 8, y, { steps: 4 });
  await page.mouse.move(end.x + end.width / 2, end.y + (edge === "top" ? 10 : end.height / 2), {
    steps: 15,
  });
}
