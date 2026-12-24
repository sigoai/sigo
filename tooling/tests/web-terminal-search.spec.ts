import { expect, test } from "@playwright/test";

import { canvas, rows, screen, takeControl } from "./web-terminal-page.ts";
import { useWebTerminals } from "./web-terminal-program.ts";

// Searching a terminal in the Web workbench, with a real core. The matching itself is the parser's.

const { startProgram, openPage } = useWebTerminals("web-search");
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

test("search finds old output, moves both ways, counts, and stays while output arrives", async ({
  browser,
}, testInfo) => {
  const program = startProgram();
  const page = await openPage(browser, program.address);
  await takeControl(page);
  const lines = Array.from({ length: 300 }, (_, line) =>
    line % 100 === 50 ? `needle ${line}` : `line ${line}`,
  );
  program.print(`\x1b[2J\x1b[H${lines.join("\r\n")}\r\nPRINTED`);
  await expect.poll(() => screen(page)).toContain("PRINTED");

  await page.keyboard.press("Meta+f");
  const search = page.getByRole("search");
  const status = search.getByRole("status");
  await expect(search.getByRole("textbox", { name: "Search this terminal" })).toBeFocused();
  await page.keyboard.type("NEEDLE");
  // The oldest match comes first, as on Desktop.
  await expect(status).toHaveText("1 of 3");
  await expect.poll(() => screen(page)).toContain("needle 50");
  await page.screenshot({ path: testInfo.outputPath("matches.png") });

  await page.keyboard.press("Enter");
  await expect(status).toHaveText("2 of 3");
  await expect.poll(() => screen(page)).toContain("needle 150");
  await page.keyboard.press("Shift+Enter");
  await expect(status).toHaveText("1 of 3");
  await expect.poll(() => screen(page)).toContain("needle 50");

  // The page stays at the match, which keeps its number among more of them.
  await page.waitForTimeout(300);
  const before = await rows(page);
  program.print(`\r\nneedle new\r\n${"more\r\n".repeat(100)}LATER`);
  await expect(status).toHaveText("1 of 4");
  expect(await rows(page)).toEqual(before);

  await search.getByRole("button", { name: "Match case" }).click();
  await expect(status).toHaveText("No results");
  await page.keyboard.press("Escape");
  await expect(search).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
  expect(program.received()).toHaveLength(0);
});

test("a match on the live screen does not scroll away", async ({ browser }) => {
  const program = startProgram();
  const page = await openPage(browser, program.address);
  await takeControl(page);
  program.print("\x1b[2J\x1b[Hneedle here\r\nPRINTED");
  await expect.poll(() => screen(page)).toContain("PRINTED");
  const box = await canvas(page).boundingBox();
  if (!box) throw new Error("no terminal");
  const first = { clip: { x: box.x, y: box.y, width: 60, height: 12 } };
  const plain = await page.screenshot(first);
  await page.keyboard.press("Meta+f");
  await page.keyboard.type("needle");
  await expect.poll(async () => plain.equals(await page.screenshot(first))).toBe(false);
  await expect(page.getByRole("search").getByRole("status")).toHaveText("1 of 1");
  program.print(`\r\n${"more\r\n".repeat(200)}LATER`);
  await page.waitForTimeout(1000);
  expect(await screen(page)).toContain("needle here");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Back to latest" }).click();
  await expect.poll(() => screen(page)).toContain("LATER");
});
