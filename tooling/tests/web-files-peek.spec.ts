import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { recordDesignShot } from "./design-shot.ts";
import {
  expectAccessible,
  filePane,
  filePeek,
  rail,
  row,
  showRail,
  tree,
  useWebFiles,
} from "./web-files-page.ts";
import { panes } from "./web-space-page.ts";
import { space, storedSpaces, writeSpaces } from "./web-spaces.ts";

// One file over the panes, and the same file as a pane (decisions 0081 and 0187, SIGO-1285).

const files = useWebFiles("web-files-peek");
test.describe.configure({ mode: "default" });
test.setTimeout(120_000);

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="teal"/></svg>`;

async function openFiles(page: Page) {
  await showRail(page, "Files");
  await expect(tree(page)).toBeVisible();
}

/** Finds a file by name and opens its peek. */
async function peek(page: Page, name: string) {
  const field = rail(page).getByRole("textbox", { name: "Filter files" });
  if ((await field.count()) === 0)
    await rail(page).getByRole("button", { name: "Filter files" }).click();
  await field.fill(name);
  await row(page, name).click();
  await expect(filePeek(page).getByRole("heading").first()).toHaveText(name);
}

test("a peek and its closing change no terminal's size; pinning adds one pane", async ({
  browser,
}) => {
  const program = files.startProgram(files.repo().repoDir);
  await writeSpaces(files.core().socketPath, [space("work", program.address)]);
  const page = await files.openSpace(browser, "work");
  await openFiles(page);
  // The rail takes its width from the panes, and only that.
  await page.waitForTimeout(1_000);
  const sizes = program.sizes();
  await row(page, "README.md").click();
  await expect(filePeek(page)).toBeVisible();
  await expect(filePeek(page)).toContainText("Modified line.");
  await expectAccessible(page, '[data-slot="file-peek"]');
  await page.waitForTimeout(700);
  await page.keyboard.press("Escape");
  await expect(filePeek(page)).toHaveCount(0);
  await page.waitForTimeout(700);
  expect(program.sizes()).toEqual(sizes);

  await row(page, "README.md").click();
  await filePeek(page).getByRole("button", { name: "Open as pane" }).click();
  await expect(filePane(page)).toContainText("Modified line.", { timeout: 15_000 });
  await expect(panes(page)).toHaveCount(2);
  await recordDesignShot(page, { board: "FilePeek", state: { peek: "pane" }, theme: "light" });
  const stored = JSON.stringify(await storedSpaces(files.core().socketPath));
  expect(stored).toContain(join(files.repo().repoDir, "README.md"));
});

test("code has colors, Markdown is laid out, and images show", async ({ browser }) => {
  const { repoDir } = files.repo();
  mkdirSync(join(repoDir, "docs"));
  writeFileSync(
    join(repoDir, "docs", "guide.md"),
    "# Guide\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst x = 1;\n```\n",
  );
  writeFileSync(join(repoDir, "docs", "shape.svg"), SVG);
  const program = files.startProgram(repoDir);
  await writeSpaces(files.core().socketPath, [space("work", program.address)]);
  const page = await files.openSpace(browser, "work");
  await openFiles(page);

  await peek(page, "index.ts");
  const code = filePeek(page).getByText("export", { exact: true });
  const plain = filePeek(page).getByText("app", { exact: false }).first();
  await expect(plain).toBeVisible();
  await expect
    .poll(
      async () =>
        (await code.count()) > 0 && code.first().evaluate((node) => getComputedStyle(node).color),
    )
    .not.toBe(await filePeek(page).evaluate((node) => getComputedStyle(node).color));
  await page.keyboard.press("Escape");

  await peek(page, "guide.md");
  const guide = filePeek(page);
  await expect(guide.getByRole("heading", { name: "Guide", level: 1 })).toBeVisible();
  await expect(guide.getByRole("listitem")).toHaveCount(2);
  await expect(guide.getByRole("table")).toContainText("1");
  await recordDesignShot(page, { board: "FilePeek", state: { peek: "markdown" }, theme: "light" });
  await guide.getByRole("tab", { name: "Source" }).click();
  await expect(guide).toContainText("# Guide");
  await page.keyboard.press("Escape");

  for (const [name, width] of [
    ["pixel.png", 1],
    ["shape.svg", 120],
  ] as const) {
    await peek(page, name);
    const image = filePeek(page).getByRole("img", { name: `Preview of ${name}` });
    await expect
      .poll(() => image.evaluate((node: HTMLImageElement) => node.complete && node.naturalWidth))
      .toBe(width);
    if (name === "shape.svg")
      await recordDesignShot(page, { board: "FilePeek", state: { peek: "image" }, theme: "light" });
    await page.keyboard.press("Escape");
  }
});

test("a large, a binary, a damaged and an unreadable file explain themselves", async ({
  browser,
}) => {
  const { repoDir } = files.repo();
  const png = readFileSync(join(repoDir, "assets", "pixel.png"));
  writeFileSync(join(repoDir, "broken.png"), png.fill(0x2a, 40));
  writeFileSync(join(repoDir, "locked.txt"), "secret", { mode: 0o000 });
  const program = files.startProgram(repoDir);
  await writeSpaces(files.core().socketPath, [space("work", program.address)]);
  const page = await files.openSpace(browser, "work");
  await openFiles(page);

  await peek(page, "large.txt");
  await expect(filePeek(page)).toContainText("line 0001");
  await expect(filePeek(page)).toContainText("2,000");
  await recordDesignShot(page, { board: "FilePeek", state: { peek: "oversized" }, theme: "light" });
  await page.keyboard.press("Escape");

  await peek(page, "sample.bin");
  await expect(filePeek(page).getByRole("button", { name: "Copy path" })).toBeVisible();
  await expect(filePeek(page).getByRole("button", { name: "Open as pane" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await peek(page, "broken.png");
  await expect(filePeek(page)).toContainText("This image can't be shown");
  await page.keyboard.press("Escape");

  await peek(page, "locked.txt");
  await expect(filePeek(page).getByRole("status")).toContainText("could not read it");
  await expect(filePeek(page).getByRole("button", { name: "Try again" })).toBeVisible();
});
