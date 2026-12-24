import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { filePeek, useWebFiles } from "./web-files-page.ts";
import { observing } from "./web-space-page.ts";
import { space, writeSpaces } from "./web-spaces.ts";
import { screen, viewport } from "./web-terminal-page.ts";
import { cellPoint } from "./web-terminal-program.ts";

// A file path in the output of a terminal opens a peek (ADR-0038, SIGO-1285).

const files = useWebFiles("web-files-terminal");
test.describe.configure({ mode: "default" });
test.setTimeout(120_000);

const cursor = (page: Page) => viewport(page).evaluate((host: HTMLElement) => host.style.cursor);

test("Command-click on a path opens the file at its line, and takes no control", async ({
  browser,
}) => {
  const { repoDir, nonRepoDir } = files.repo();
  mkdirSync(join(repoDir, "lib"));
  writeFileSync(
    join(repoDir, "lib", "long.ts"),
    Array.from({ length: 400 }, (_, line) => `export const n${line + 1} = 0;`).join("\n"),
  );
  const program = files.startPrinter(repoDir);
  await writeSpaces(files.core().socketPath, [space("work", program.address)]);
  const page = await files.openSpace(browser, "work");
  await expect(observing(page)).toBeVisible({ timeout: 20_000 });
  const shell = (folder: string) => `\x1b]7;file://${folder}\x1b\\`;
  program.print(
    `\x1b[2J\x1b[H${repoDir}/lib/long.ts:300\r\n` +
      `${shell(repoDir)}README.md no/such.ts\r\n` +
      `\x1b]8;;file://${nonRepoDir}/plain.txt\x1b\\here\x1b]8;;\x1b\\\r\nPRINTED`,
  );
  await expect.poll(() => screen(page)).toContain("PRINTED");
  const size = program.size();
  const point = (col: number, row: number) => cellPoint(page, size, col, row);
  const commandClick = async (col: number, row: number) => {
    const { x, y } = await point(col, row);
    await page.keyboard.down("Meta");
    await page.mouse.click(x, y);
    await page.keyboard.up("Meta");
  };

  await commandClick(5, 0);
  await expect(filePeek(page).getByRole("heading").first()).toHaveText("long.ts");
  await expect(filePeek(page).getByText("n300", { exact: false })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(filePeek(page)).toHaveCount(0);

  // A name counts from the folder that the shell reported.
  await commandClick(2, 1);
  await expect(filePeek(page).getByRole("heading").first()).toHaveText("README.md");
  await page.keyboard.press("Escape");

  await commandClick(1, 2);
  await expect(filePeek(page)).toContainText("outside git repo");
  await page.keyboard.press("Escape");

  // What the computer does not have is no link.
  const real = await point(2, 1);
  await page.mouse.move(real.x, real.y);
  await expect.poll(() => cursor(page)).toBe("pointer");
  const missing = await point(12, 1);
  await page.mouse.move(missing.x, missing.y);
  await expect.poll(() => cursor(page)).toBe("");
  await commandClick(12, 1);
  await page.waitForTimeout(500);
  await expect(filePeek(page)).toHaveCount(0);

  await expect(observing(page)).toBeVisible();
  expect(program.received()).toHaveLength(0);
  expect(program.size()).toBe(size);
});
