import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { recordDesignShot } from "./design-shot.ts";
import {
  expectAccessible,
  filePeek,
  rail,
  row,
  showRail,
  tree,
  useWebFiles,
} from "./web-files-page.ts";
import { input } from "./web-space-page.ts";
import { space, writeSpaces } from "./web-spaces.ts";

// The folder of the focused terminal as a tree, and the search in it (SIGO-1285).

const files = useWebFiles("web-files-tree");
test.describe.configure({ mode: "default" });
test.setTimeout(120_000);

test("folders open by mouse and keyboard, and a new file appears by itself", async ({
  browser,
}) => {
  const { repoDir } = files.repo();
  const program = files.startProgram(repoDir);
  await writeSpaces(files.core().socketPath, [space("work", program.address)]);
  const page = await files.openSpace(browser, "work");
  await showRail(page, "Files");
  await expect(row(page, "README.md")).toBeVisible();
  await expectAccessible(page, '[data-slot="files-rail"]');
  // The rail is a card level with the panes.
  const card = await rail(page).locator("> div").boundingBox();
  const pane = await page.locator('[data-slot="pane"]:visible').boundingBox();
  expect([card?.y, card?.height]).toEqual([pane?.y, pane?.height]);

  await row(page, "src").click();
  await expect(row(page, "untracked.ts")).toBeVisible();
  writeFileSync(join(repoDir, "src", "fresh.ts"), "export {};\n");
  await expect(row(page, "fresh.ts")).toBeVisible({ timeout: 10_000 });

  await recordDesignShot(page, {
    board: "DeskFiles",
    state: { files: "ready", titlebar: "mac" },
    theme: "light",
  });

  // The keyboard: close the folder, go on, open the file.
  await tree(page).focus();
  await page.keyboard.type("src");
  await page.keyboard.press("ArrowLeft");
  await expect(row(page, "fresh.ts")).toHaveCount(0);
  await page.keyboard.type("README");
  await page.keyboard.press("Space");
  await expect(filePeek(page)).toContainText("Initial line.");
});

test("search finds files in folders that are closed, and Escape ends it", async ({ browser }) => {
  const program = files.startProgram(files.repo().repoDir);
  await writeSpaces(files.core().socketPath, [space("work", program.address)]);
  const page = await files.openSpace(browser, "work");
  await showRail(page, "Files");
  await rail(page).getByRole("button", { name: "Filter files" }).click();
  const field = rail(page).getByRole("textbox", { name: "Filter files" });
  await field.fill("leaf");
  await expect(row(page, "leaf.ts")).toBeVisible();
  await expect(row(page, "README.md")).toHaveCount(0);
  await field.fill("no-such-file");
  await expect(rail(page).getByRole("status").filter({ hasText: "No files" })).toBeVisible();
  await field.press("Escape");
  await expect(row(page, "README.md")).toBeVisible();
});

test("a path is inserted into the terminal as one word, and not run", async ({ browser }) => {
  const { repoDir } = files.repo();
  mkdirSync(join(repoDir, "a b"));
  writeFileSync(join(repoDir, "a b", "it's.txt"), "x");
  const program = files.startProgram(repoDir);
  await writeSpaces(files.core().socketPath, [space("work", program.address)]);
  const page = await files.openSpace(browser, "work");
  await expect(input(page)).toBeAttached();
  await showRail(page, "Files");
  await row(page, "README.md").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Insert path" }).click();
  await expect.poll(() => program.received()).toBe(join(repoDir, "README.md"));
  await expect(input(page)).toBeFocused();

  await row(page, "a b").click();
  await row(page, "it's.txt").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Insert path" }).click();
  await expect
    .poll(() => program.received())
    .toBe(`${join(repoDir, "README.md")}'${repoDir}/a b/it'\\''s.txt'`);
  expect(program.received()).not.toMatch(/[\r\n]/);

  // From the menu of a peek too, which closes for it.
  await row(page, "README.md").click();
  await filePeek(page).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Insert path" }).click();
  await expect(filePeek(page)).toHaveCount(0);
  await expect(input(page)).toBeFocused();
  await expect.poll(() => program.received()).toMatch(/'.*README\.md$/);
});
