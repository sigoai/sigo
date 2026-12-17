import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";
import { TOGGLE_SCRATCH_KEY } from "./scratch-chord.ts";
import { withScratchWorkbench } from "./scratch-fixture.ts";
import { addLinkedWorktree, listReplySchema, readCoreScreen } from "./scratch-terminal-fixture.ts";
const hc = process.env.SIGO_TEST_HC;
test.skip(!hc, "Requires an isolated real hc");

test.describe("Scratch root following and Files rail alignment (SIGO-606)", () => {
  test("switches Scratch automatically across worktree panes while open and preserves original Scratch history", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-scratch-606-wt-");
    const files = createFilesRepoFixture();
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    try {
      const worktreeDir = addLinkedWorktree(
        files.repoDir,
        join(files.baseDir, "repo-feature"),
        "feature-606",
      );
      core = await startCore(join(root, "core"), "scratch-wt-main", undefined, {
        probeCwd: files.nestedDir,
        extraTerminals: [{ name: "feature-shell", cwd: worktreeDir }],
      });

      const listed = listReplySchema.parse(
        (await coreRpc(core.socketPath, "terminal.list", { all: true })).result,
      );
      const featureTerm = listed.terminals.find((t) => t.name === "feature-shell");
      expect(featureTerm).toBeDefined();
      if (!featureTerm) throw new Error("Missing feature-shell terminal");

      expect(
        (
          await layoutRpc(core.socketPath, "doc.set", {
            version: 0,
            value: {
              spaces: [
                {
                  id: "sp-wt",
                  name: "Worktrees",
                  folder: files.repoDir,
                  tabs: [
                    {
                      id: "tab-wt",
                      name: "Compare",
                      root: {
                        id: "row-wt",
                        type: "row",
                        children: [
                          { id: "pane-main", type: "block", content: { terminal: "t7" } },
                          {
                            id: "pane-feature",
                            type: "block",
                            content: { terminal: featureTerm.address },
                          },
                        ],
                      },
                    },
                  ],
                },
              ],
            },
          })
        ).result,
      ).toEqual({ version: 1 });

      const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      try {
        await page.setViewportSize({ width: 1440, height: 900 });
        await env.signIn(page);
        await page.goto(env.href);

        const paneMain = page.locator('[data-layout-pane="pane-main"]');
        const paneFeature = page.locator('[data-layout-pane="pane-feature"]');
        const scratchSheet = page.locator("[data-scratch-sheet]");
        await expect(paneMain).toBeVisible();
        await expect(paneFeature).toBeVisible();

        // 1. Focus worktree 1 pane and summon Scratch.
        const mainInput = paneMain.getByRole("textbox", { name: "Terminal input" });
        await expect(mainInput).toBeAttached();
        await paneMain.click();
        await expect(mainInput).toBeFocused();
        await page.keyboard.press(TOGGLE_SCRATCH_KEY);
        await expect(scratchSheet).toBeVisible();
        await expect(scratchSheet.getByRole("heading", { name: "Scratch · repo" })).toBeVisible();

        const mainScratchAddr = await scratchSheet.getAttribute("data-scratch-address");
        expect(mainScratchAddr).toBeTruthy();
        if (!mainScratchAddr) throw new Error("Missing main Scratch address");

        const scratchInput = scratchSheet.getByRole("textbox", { name: "Terminal input" });
        await expect(scratchInput).toBeFocused();
        await page.keyboard.type('echo "MAIN_WT_HISTORY_606=$(pwd)"');
        await page.keyboard.press("Enter");
        await expect
          .poll(() => readCoreScreen(core!.socketPath, mainScratchAddr), { timeout: 10_000 })
          .toContain(`MAIN_WT_HISTORY_606=${files.repoDir}`);

        // 2. While Scratch is open, click the pane in worktree 2: Scratch stays open and switches root.
        await paneFeature.click();
        await expect(scratchSheet).toBeVisible();
        await expect(
          scratchSheet.getByRole("heading", { name: "Scratch · repo-feature" }),
        ).toBeVisible();

        await expect
          .poll(() => scratchSheet.getAttribute("data-scratch-address"))
          .not.toBe(mainScratchAddr);
        const featureScratchAddr = await scratchSheet.getAttribute("data-scratch-address");
        expect(featureScratchAddr).toBeTruthy();
        if (!featureScratchAddr) throw new Error("Missing feature Scratch address");

        await scratchSheet.locator(".scratch-sheet-body").click();
        await expect(scratchSheet.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
        await page.keyboard.type('echo "FEATURE_WT_606=$(pwd)"');
        await page.keyboard.press("Enter");
        await expect
          .poll(() => readCoreScreen(core!.socketPath, featureScratchAddr), { timeout: 10_000 })
          .toContain(`FEATURE_WT_606=${worktreeDir}`);

        // 3. Click back to worktree 1 pane: Scratch switches back to original terminal with history intact.
        await paneMain.click();
        await expect(scratchSheet).toBeVisible();
        await expect(scratchSheet.getByRole("heading", { name: "Scratch · repo" })).toBeVisible();
        await expect(scratchSheet).toHaveAttribute("data-scratch-address", mainScratchAddr);
        expect(await readCoreScreen(core.socketPath, mainScratchAddr)).toContain(
          `MAIN_WT_HISTORY_606=${files.repoDir}`,
        );
      } finally {
        await env.dispose();
      }
    } finally {
      try {
        await core?.stop();
      } finally {
        try {
          files.cleanup();
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }
    }
  });

  test("preserves user cd subdirectory across hide and re-summon without injecting keystrokes", async ({
    page,
  }) => {
    await withScratchWorkbench(
      page,
      async ({ files, scratchSheet, pressToggleScratch, readTerminalScreen }) => {
        await pressToggleScratch();
        await expect(scratchSheet).toBeVisible();
        const scratchInput = scratchSheet.getByRole("textbox", { name: "Terminal input" });
        await expect(scratchInput).toBeFocused();

        const scratchAddress = await scratchSheet.getAttribute("data-scratch-address");
        expect(scratchAddress).toBeTruthy();
        if (!scratchAddress) throw new Error("Missing Scratch address");

        await page.keyboard.type('cd apps/web/src && echo "CD_BEFORE_HIDE_606=$(pwd)"');
        await page.keyboard.press("Enter");
        await expect
          .poll(() => readTerminalScreen(scratchAddress), { timeout: 10_000 })
          .toContain(`CD_BEFORE_HIDE_606=${files.nestedDir}`);

        // Hide Scratch and re-summon it: cwd must remain in `apps/web/src`.
        await pressToggleScratch();
        await expect(scratchSheet).toBeHidden();
        await pressToggleScratch();
        await expect(scratchSheet).toBeVisible();
        await expect(scratchSheet).toHaveAttribute("data-scratch-address", scratchAddress);
        await expect(scratchSheet.getByRole("textbox", { name: "Terminal input" })).toBeFocused();

        await page.keyboard.type('echo "CWD_AFTER=$(pwd)"');
        await page.keyboard.press("Enter");
        await expect
          .poll(() => readTerminalScreen(scratchAddress), { timeout: 10_000 })
          .toContain(`CWD_AFTER=${files.nestedDir}`);
      },
      { cwdKind: "nested-git" },
    );
  });

  test("aligns Scratch and Files rail root across File Peek, File pane, and empty tab Space repository", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-scratch-606-align-");
    const files = createFilesRepoFixture();
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    try {
      const worktreeDir = addLinkedWorktree(
        files.repoDir,
        join(files.baseDir, "repo-feature"),
        "feature-align-606",
      );
      const featureReadme = join(worktreeDir, "README.md");

      core = await startCore(join(root, "core"), "scratch-align-main", undefined, {
        probeCwd: files.nestedDir,
      });

      expect(
        (
          await layoutRpc(core.socketPath, "doc.set", {
            version: 0,
            value: {
              spaces: [
                {
                  id: "sp-main",
                  name: "Main Space",
                  folder: files.repoDir,
                  tabs: [
                    {
                      id: "tab-mixed",
                      name: "Mixed",
                      root: {
                        id: "row-mixed",
                        type: "row",
                        children: [
                          { id: "pane-term", type: "block", content: { terminal: "t7" } },
                          {
                            id: "pane-file",
                            type: "block",
                            content: { file: { path: featureReadme } },
                          },
                        ],
                      },
                    },
                  ],
                },
                {
                  id: "sp-empty",
                  name: "Feature Empty",
                  folder: worktreeDir,
                  tabs: [],
                },
              ],
            },
          })
        ).result,
      ).toEqual({ version: 1 });

      const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      try {
        await page.setViewportSize({ width: 1440, height: 900 });
        await env.signIn(page);
        await page.goto(env.href);

        const paneTerm = page.locator('[data-layout-pane="pane-term"]');
        const paneFile = page.locator('[data-layout-pane="pane-file"]');
        const scratchSheet = page.locator("[data-scratch-sheet]");
        await expect(paneTerm).toBeVisible();
        await expect(paneFile).toBeVisible();

        // Open Files rail so we can assert exact root name agreement across all 3 scenarios.
        await page.getByRole("button", { name: "Show files" }).click();
        const filesRail = page.getByRole("complementary", { name: "Files" });
        const railRootName = filesRail.locator('[data-slot="files-root-row"] .files-root-name');

        // A. Peek open: underlying terminal pane (`repo`) stays the shared root for both Files rail and Scratch.
        await paneTerm.click();
        await expect(railRootName).toHaveText("repo");
        await expect(filesRail.getByRole("treeitem", { name: "README.md" })).toBeVisible();
        await filesRail.getByRole("treeitem", { name: "README.md" }).click();
        const filePeek = page.locator('[data-slot="file-peek"]');
        await expect(filePeek).toBeVisible();

        await page.keyboard.press(TOGGLE_SCRATCH_KEY);
        await expect(scratchSheet).toBeVisible();
        await expect(scratchSheet.getByRole("heading", { name: "Scratch · repo" })).toBeVisible();
        await expect(railRootName).toHaveText("repo");

        // Hide Scratch and dismiss File Peek.
        await page.keyboard.press(TOGGLE_SCRATCH_KEY);
        await expect(scratchSheet).toBeHidden();
        await filePeek.click();
        await page.keyboard.press("Escape");
        await expect(filePeek).toBeHidden();

        // B. Focused File pane: both Files rail and Scratch resolve the File pane's worktree (`repo-feature`).
        await paneFile.click();
        await expect(railRootName).toHaveText("repo-feature");

        await page.keyboard.press(TOGGLE_SCRATCH_KEY);
        await expect(scratchSheet).toBeVisible();
        await expect(
          scratchSheet.getByRole("heading", { name: "Scratch · repo-feature" }),
        ).toBeVisible();
        const featureScratchAddr = await scratchSheet.getAttribute("data-scratch-address");
        expect(featureScratchAddr).toBeTruthy();
        if (!featureScratchAddr) throw new Error("Missing feature Scratch address");

        await expect(scratchSheet.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
        await page.keyboard.type('echo "FILE_PANE_ROOT_606=$(pwd)"');
        await page.keyboard.press("Enter");
        await expect
          .poll(() => readCoreScreen(core!.socketPath, featureScratchAddr), { timeout: 10_000 })
          .toContain(`FILE_PANE_ROOT_606=${worktreeDir}`);

        await page.keyboard.press(TOGGLE_SCRATCH_KEY);
        await expect(scratchSheet).toBeHidden();

        // C. Empty tab / Space: both Files rail and Scratch resolve Space repository (`repo-feature`).
        await page.getByRole("button", { name: /Feature Empty/ }).click();
        await expect(page.getByText("No tabs in this Space yet.")).toBeVisible();
        await expect(railRootName).toHaveText("repo-feature");

        await page.keyboard.press(TOGGLE_SCRATCH_KEY);
        await expect(scratchSheet).toBeVisible();
        await expect(
          scratchSheet.getByRole("heading", { name: "Scratch · repo-feature" }),
        ).toBeVisible();
        await expect(scratchSheet).toHaveAttribute("data-scratch-address", featureScratchAddr);
      } finally {
        await env.dispose();
      }
    } finally {
      try {
        await core?.stop();
      } finally {
        try {
          files.cleanup();
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }
    }
  });
});
