import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { recordDesignShot } from "./design-shot.ts";
import {
  changedFiles,
  changesSheet,
  expectAccessible,
  filePane,
  rail,
  row,
  showRail,
  useWebFiles,
} from "./web-files-page.ts";
import { space, splitSpace, writeSpaces } from "./web-spaces.ts";

// The changes of the focused folder in the browser (decision 0187, SIGO-1285).

const files = useWebFiles("web-files-changes");
test.describe.configure({ mode: "default" });
test.setTimeout(120_000);

test("lists what changed in the folder of the terminal, and follows new changes", async ({
  browser,
}) => {
  const { repoDir } = files.repo();
  const program = files.startProgram(files.repo().nestedDir);
  await writeSpaces(files.core().socketPath, [space("work", program.address)]);
  const page = await files.openSpace(browser, "work");
  await showRail(page, "Changes");
  await expect(changedFiles(page)).toHaveText([
    /README\.md/,
    /added\.ts/,
    /deleted\.ts/,
    /untracked\.ts/,
  ]);
  await expect(rail(page)).toContainText("4 files since the last commit");
  await expectAccessible(page, '[data-slot="files-rail"]');
  await recordDesignShot(page, {
    board: "DeskFiles",
    state: { files: "changed", titlebar: "mac" },
    theme: "light",
  });

  writeFileSync(join(repoDir, "src", "later.ts"), "export const later = 1;\n");
  await expect(changedFiles(page).filter({ hasText: "later.ts" })).toBeVisible({ timeout: 10_000 });

  // A commit in the terminal empties the list.
  execFileSync("git", ["add", "-A"], { cwd: repoDir });
  execFileSync("git", ["commit", "-m", "all"], { cwd: repoDir, stdio: "ignore" });
  await expect(rail(page)).toContainText("No working-tree changes", { timeout: 15_000 });
});

test("the sheet shows every diff, refreshes the open one, and steps with the arrow keys", async ({
  browser,
}) => {
  const { repoDir } = files.repo();
  const program = files.startProgram(repoDir);
  await writeSpaces(files.core().socketPath, [space("work", program.address)]);
  const page = await files.openSpace(browser, "work");
  await expect.poll(() => program.sizes().length).toBeGreaterThan(0);
  const sizes = program.sizes();
  await showRail(page, "Changes");
  await changedFiles(page).filter({ hasText: "README.md" }).click();
  const sheet = changesSheet(page);
  const current = sheet.locator('[data-slot="changes-current"]');
  await expect(current).toHaveText("README.md");
  await expect(sheet).toContainText("Modified line.");
  await expect(sheet).toContainText("export const added = true;");
  await expect(sheet).toContainText("export const legacy = true;");
  await expectAccessible(page, '[data-slot="changes-sheet"]');
  await recordDesignShot(page, {
    board: "DeskChanges",
    state: { changes: "ready", width: "wide" },
    theme: "light",
  });

  appendFileSync(join(repoDir, "README.md"), "Written while it is open.\n");
  await expect(sheet).toContainText("Written while it is open.", { timeout: 10_000 });

  await page.keyboard.press("ArrowDown");
  await expect(current).toHaveText("added.ts");
  await page.keyboard.press("ArrowUp");
  await expect(current).toHaveText("README.md");
  await sheet.getByRole("tab", { name: "File" }).click();
  await expect(sheet).toContainText("Fixture Repo");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  expect(program.sizes()).toEqual(sizes);
});

test("a changed file opens as a pane beside the terminal", async ({ browser }) => {
  const program = files.startProgram(files.repo().repoDir);
  await writeSpaces(files.core().socketPath, [space("work", program.address)]);
  const page = await files.openSpace(browser, "work");
  await showRail(page, "Changes");
  await changedFiles(page).filter({ hasText: "added.ts" }).click();
  await expect(changesSheet(page)).toContainText("export const added = true;");
  await changesSheet(page).getByRole("button", { name: "Open as pane" }).click();
  await expect(changesSheet(page)).toHaveCount(0);
  await expect(filePane(page)).toContainText("export const added = true;", { timeout: 15_000 });
  await expect(page.locator('[data-slot="pane"]:visible')).toHaveCount(2);
});

test("on a narrow window the sheet has arrows instead of a list", async ({ browser }) => {
  const program = files.startProgram(files.repo().repoDir);
  await writeSpaces(files.core().socketPath, [space("work", program.address)]);
  const page = await files.openSpace(browser, "work", { viewport: { width: 900, height: 700 } });
  await showRail(page, "Files");
  await expect(row(page, "README.md")).toBeVisible();
  await recordDesignShot(page, {
    board: "DeskFiles",
    state: { files: "ready", titlebar: "mac", width: "narrow" },
    theme: "light",
  });
  // The tabs stay in reach beside the rail.
  const strip = page.locator('[data-slot="tab-strip"]');
  const filesButton = strip.getByRole("button", { name: "Files" });
  const changesButton = strip.getByRole("button", { name: "Changes" });
  await expect(filesButton).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-right-rail-toggle]")).toHaveCount(0);
  await filesButton.click();
  await expect(rail(page)).toHaveCount(0);
  await changesButton.click();
  await expect(changesButton).toHaveAttribute("aria-pressed", "true");
  await expect(changesButton).toContainText("4");
  await page.keyboard.press("Escape");
  await expect(changesButton).toBeFocused();
  await expect(rail(page)).toHaveCount(0);
  await showRail(page, "Changes");
  await changedFiles(page).filter({ hasText: "README.md" }).click();
  const sheet = changesSheet(page);
  await expect(sheet).toContainText("1 of 4");
  await expect(sheet.getByRole("navigation", { name: "Changed files" })).toHaveCount(0);
  await sheet.getByRole("button", { name: "Next file" }).click();
  await expect(sheet).toContainText("2 of 4");
  await recordDesignShot(page, {
    board: "DeskChanges",
    state: { changes: "ready", width: "narrow" },
    theme: "light",
  });
});

test("the rail follows the focused pane, and a folder without Git says so", async ({ browser }) => {
  const { repoDir, nonRepoDir } = files.repo();
  const [first, second] = [files.startProgram(repoDir), files.startProgram(nonRepoDir)];
  await writeSpaces(files.core().socketPath, [splitSpace("work", first.address, second.address)]);
  const page = await files.openSpace(browser, "work");
  await showRail(page, "Changes");
  await page.locator('[data-pane-id="work-pane-1"]').click();
  await expect(rail(page)).toContainText("Not a Git repository", { timeout: 15_000 });
  await page.locator('[data-pane-id="work-pane-0"]').click();
  await expect(changedFiles(page)).toHaveCount(4, { timeout: 15_000 });
});
