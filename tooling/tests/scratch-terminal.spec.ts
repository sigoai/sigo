import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";
import { withScratchWorkbench } from "./scratch-fixture.ts";

const hc = process.env.SIGO_TEST_HC;
test.skip(!hc, "Requires an isolated real hc");

test.describe("Scratch terminal main path (SIGO-604)", () => {
  test("Ctrl+` summons and hides Scratch at Git root with immediate input, zero pane resize, and preserved history", async ({
    page,
  }) => {
    await withScratchWorkbench(
      page,
      async ({
        files,
        scratchSheet,
        mainPane,
        pressToggleScratch,
        probe,
        readTerminalFacts,
        readTerminalScreen,
      }) => {
        // Confirm main layout pane receives input and record its exact PTY grid & SIGWINCH count.
        await page.keyboard.type("A");
        await expect.poll(async () => (await probe()).keys).toContain("41");
        const before = await probe();
        const beforeGrid = before.grid;
        const beforeWinches = before.winches ?? 0;

        // 1. Summon Scratch via Ctrl+` from inside the focused terminal pane.
        await pressToggleScratch();
        await expect(scratchSheet).toBeVisible();
        await expect(scratchSheet.getByRole("heading", { name: "Scratch · repo" })).toBeVisible();
        await expect(scratchSheet.getByText("Observing")).toHaveCount(0);

        const scratchInput = scratchSheet.getByRole("textbox", { name: "Terminal input" });
        await expect(scratchInput).toBeFocused();

        const scratchAddress = await scratchSheet.getAttribute("data-scratch-address");
        expect(scratchAddress).toBeTruthy();
        if (!scratchAddress) throw new Error("Missing scratch terminal address");

        // 2. First keystroke goes directly to Scratch shell without Observing; cwd is Git worktree root.
        await page.keyboard.type('pwd && echo "SIGO_SCRATCH""_OK_604"');
        await page.keyboard.press("Enter");

        await expect
          .poll(() => readTerminalScreen(scratchAddress), { timeout: 10_000 })
          .toContain("SIGO_SCRATCH_OK_604");
        const screen = await readTerminalScreen(scratchAddress);
        expect(screen).toContain(files.repoDir);
        expect(screen).not.toContain(files.nestedDir);

        // 3. Scratch PTY follows the 40% bottom sheet dimensions (fewer rows than the full pane).
        await expect
          .poll(async () => {
            const facts = await readTerminalFacts(scratchAddress);
            return facts.size?.rows ?? facts.rows ?? 0;
          })
          .toBeLessThan(beforeGrid[1]);
        const scratchFacts = await readTerminalFacts(scratchAddress);
        const scratchCols = scratchFacts.size?.cols ?? scratchFacts.cols ?? 0;
        const scratchRows = scratchFacts.size?.rows ?? scratchFacts.rows ?? 0;
        expect(scratchCols).toBeGreaterThanOrEqual(80);
        expect(scratchRows).toBeGreaterThanOrEqual(5);
        expect(scratchRows).toBeLessThan(beforeGrid[1]);

        // 4. Layout pane PTY dimensions and SIGWINCH count remained completely untouched.
        const whileOpen = await probe();
        expect(whileOpen.grid).toEqual(beforeGrid);
        expect(whileOpen.winches ?? 0).toBe(beforeWinches);

        // 5. Press Ctrl+` while focused inside Scratch: sheet hides and shell does not receive Ctrl+`.
        const screenBeforeHide = await readTerminalScreen(scratchAddress);
        await pressToggleScratch();
        await expect(scratchSheet).toBeHidden();

        // Layout pane PTY still untouched and focus returned so typing reaches the main pane directly.
        const mainInput = mainPane.getByRole("textbox", { name: "Terminal input" });
        await expect(mainInput).toBeFocused();
        await page.keyboard.type("B");
        await expect.poll(async () => (await probe()).keys).toContain("4142");
        const afterHide = await probe();
        expect(afterHide.grid).toEqual(beforeGrid);
        expect(afterHide.winches ?? 0).toBe(beforeWinches);

        // Scratch terminal stays alive in core and did not receive raw backtick characters on hide.
        const factsAfterHide = await readTerminalFacts(scratchAddress);
        expect(factsAfterHide.state).toBe("live");
        const screenAfterHide = await readTerminalScreen(scratchAddress);
        expect(screenAfterHide).toBe(screenBeforeHide);

        // 6. Summon again: reuses the exact same terminal and preserves history.
        await pressToggleScratch();
        await expect(scratchSheet).toBeVisible();
        await expect(scratchSheet).toHaveAttribute("data-scratch-address", scratchAddress);
        await expect
          .poll(() => readTerminalScreen(scratchAddress))
          .toContain("SIGO_SCRATCH_OK_604");
      },
      { cwdKind: "nested-git" },
    );
  });

  test("falls back to the terminal directory when outside a Git repository", async ({ page }) => {
    await withScratchWorkbench(
      page,
      async ({ files, scratchSheet, pressToggleScratch, readTerminalScreen }) => {
        await pressToggleScratch();
        await expect(scratchSheet).toBeVisible();
        await expect(
          scratchSheet.getByRole("heading", { name: "Scratch · plain-folder" }),
        ).toBeVisible();

        const scratchInput = scratchSheet.getByRole("textbox", { name: "Terminal input" });
        await expect(scratchInput).toBeFocused();
        const scratchAddress = await scratchSheet.getAttribute("data-scratch-address");
        expect(scratchAddress).toBeTruthy();
        if (!scratchAddress) throw new Error("Missing scratch terminal address");

        await page.keyboard.type('pwd && echo "SIGO_NON""_GIT_OK"');
        await page.keyboard.press("Enter");

        await expect
          .poll(() => readTerminalScreen(scratchAddress), { timeout: 10_000 })
          .toContain("SIGO_NON_GIT_OK");
        const screen = await readTerminalScreen(scratchAddress);
        expect(screen).toContain(files.nonRepoDir);
      },
      { cwdKind: "non-git" },
    );
  });
});

async function openCommandPalette(page: Page) {
  const sidebar = page.getByRole("complementary", { name: "Sidebar" });
  await sidebar.getByRole("button", { name: "Jump to terminal or Space" }).click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  return palette;
}

test.describe("Scratch visibility and Toggle Scratch command (SIGO-605)", () => {
  test("hides Scratch from Inbox, Cmd+K terminal list, and tab names (open, hidden, and as sole live terminal)", async ({
    page,
  }) => {
    await withScratchWorkbench(
      page,
      async ({
        files,
        socketPath,
        scratchSheet,
        pressToggleScratch,
        readTerminalScreen,
        listCoreTerminals,
      }) => {
        const sidebar = page.getByRole("complementary", { name: "Sidebar" });
        const tabsBefore = await page.getByRole("tab").allTextContents();
        expect(tabsBefore).toEqual(["Scratch Tab"]);

        // 1. Summon Scratch and give it a unique terminal title so any leak into Inbox, Cmd+K, or tabs is unmistakable.
        await pressToggleScratch();
        await expect(scratchSheet).toBeVisible();
        const scratchInput = scratchSheet.getByRole("textbox", { name: "Terminal input" });
        await expect(scratchInput).toBeFocused();
        await expect(scratchSheet).toHaveAttribute("data-scratch-address", /.+/);
        const scratchAddress = await scratchSheet.getAttribute("data-scratch-address");
        expect(scratchAddress).toBeTruthy();
        if (!scratchAddress) throw new Error("Missing scratch terminal address");

        await page.keyboard.type(
          "printf '\\033]0;SIGO_SCRATCH_UNIQUE_605\\007' && echo SCRATCH_TITLE_\"\"READY",
        );
        await page.keyboard.press("Enter");
        await expect
          .poll(() => readTerminalScreen(scratchAddress), { timeout: 10_000 })
          .toContain("SCRATCH_TITLE_READY");

        // Verify /api/terminals exposes derived readonly `scratch: { root }` without leaking raw `labels`.
        const directoryPayload = await page.evaluate(async () => {
          const response = await fetch("/api/terminals", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          });
          return response.json() as Promise<{
            cores: Array<{
              terminals: Array<{
                address: string;
                scratch?: { root: string; foregroundBusy?: boolean };
                labels?: unknown;
              }>;
            }>;
          }>;
        });
        const projectedScratch = directoryPayload.cores
          .flatMap((core) => core.terminals)
          .find((terminal) => terminal.address === scratchAddress);
        expect(projectedScratch?.scratch?.root).toBe(files.repoDir);
        expect(projectedScratch?.scratch?.foregroundBusy ?? false).toBe(false);
        expect("labels" in (projectedScratch ?? {})).toBe(false);

        const assertHiddenEverywhere = async () => {
          // Tab names remain unchanged and never include Scratch.
          await expect(page.getByRole("tab")).toHaveText(["Scratch Tab"]);

          // Sidebar Inbox contains neither the Scratch address nor its unique title.
          await expect(sidebar.locator(`[data-inbox-entry*='"${scratchAddress}"']`)).toHaveCount(0);
          await expect(sidebar.getByText("SIGO_SCRATCH_UNIQUE_605")).toHaveCount(0);
          await expect(sidebar.getByText(scratchAddress, { exact: true })).toHaveCount(0);

          // Cmd+K terminal list excludes Scratch (both by address and by unique title) while listing regular terminals.
          const palette = await openCommandPalette(page);
          const input = palette.getByPlaceholder("Search or run a command");
          await input.fill("scratch-main-pane");
          await expect(palette.getByRole("option", { name: /scratch-main-pane/ })).toBeVisible();

          // Fuzzy matching may still surface Commands (for example `t8` in "Select tab 8"), but never a terminal row.
          await input.fill(scratchAddress);
          await expect(palette.locator('[data-kind="terminal"]')).toHaveCount(0);

          await input.fill("SIGO_SCRATCH_UNIQUE_605");
          await expect(palette.getByText("No results found")).toBeVisible();

          // Esc clears the query first, then closes (ADR-0065).
          await page.keyboard.press("Escape");
          await page.keyboard.press("Escape");
          await expect(palette).toBeHidden();
        };

        // 2. Hidden from all lists while Scratch is open.
        await assertHiddenEverywhere();

        // 3. Hide Scratch and verify it stays hidden from all lists while closed.
        await pressToggleScratch();
        await expect(scratchSheet).toBeHidden();
        await assertHiddenEverywhere();

        // 4. End the regular main pane so Scratch is the ONLY live terminal in core: Inbox fallback still excludes Scratch.
        await coreRpc(socketPath, "terminal.kill", { terminal: "t7" });
        await expect
          .poll(async () => {
            const live = (await listCoreTerminals()).filter((t) => t.state === "live");
            return live.map((t) => t.address);
          })
          .toEqual([scratchAddress]);

        await expect(sidebar.locator(`[data-inbox-entry*='"${scratchAddress}"']`)).toHaveCount(0);
        await expect(sidebar.getByText("SIGO_SCRATCH_UNIQUE_605")).toHaveCount(0);
        await expect(sidebar.getByText(scratchAddress, { exact: true })).toHaveCount(0);

        // 5. Clearing sigo.scratch on core propagates via live labels delta so the terminal surfaces in Cmd+K without reload.
        await coreRpc(socketPath, "terminal.label", {
          terminal: scratchAddress,
          labels: { "sigo.scratch": "" },
        });
        const promotedPalette = await openCommandPalette(page);
        await promotedPalette
          .getByPlaceholder("Search or run a command")
          .fill("SIGO_SCRATCH_UNIQUE_605");
        await expect(
          promotedPalette.getByRole("option", { name: /SIGO_SCRATCH_UNIQUE_605/ }),
        ).toBeVisible({ timeout: 10_000 });
        // Esc clears the query first, then closes (ADR-0065).
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await expect(promotedPalette).toBeHidden();
      },
      { cwdKind: "nested-git" },
    );
  });

  test("Cmd+K Toggle Scratch displays its shortcut hint and toggles Scratch with proper focus handoff", async ({
    page,
  }) => {
    await withScratchWorkbench(
      page,
      async ({ scratchSheet, mainPane, probe, readTerminalScreen }) => {
        const beforeKeys = (await probe()).keys;

        // 1. Search "scratch" in Cmd+K and verify Toggle Scratch appears with its Ctrl+` / ⌃` shortcut hint.
        const palette = await openCommandPalette(page);
        const searchInput = palette.getByPlaceholder("Search or run a command");
        await searchInput.fill("scratch");

        const toggleOption = palette.getByRole("option", { name: /Toggle Scratch/ });
        await expect(toggleOption).toBeVisible();
        await expect(toggleOption).not.toHaveAttribute("aria-disabled", "true");
        await expect(toggleOption).toContainText(/(?:⌃`|Ctrl\+`)/);

        // 2. Executing Toggle Scratch closes Cmd+K, opens Scratch, and focuses Scratch input without focus-trap stealback.
        await toggleOption.click();
        await expect(palette).toBeHidden();
        await expect(scratchSheet).toBeVisible();

        const scratchInput = scratchSheet.getByRole("textbox", { name: "Terminal input" });
        await expect(scratchInput).toBeFocused();
        await expect(scratchSheet).toHaveAttribute("data-scratch-address", /.+/);

        const scratchAddress = await scratchSheet.getAttribute("data-scratch-address");
        expect(scratchAddress).toBeTruthy();
        if (!scratchAddress) throw new Error("Missing scratch terminal address");

        await page.keyboard.type('echo SIGO_CMDK_""TOGGLE_605');
        await page.keyboard.press("Enter");
        await expect
          .poll(() => readTerminalScreen(scratchAddress), { timeout: 10_000 })
          .toContain("SIGO_CMDK_TOGGLE_605");
        expect((await probe()).keys).toBe(beforeKeys);

        // 3. Running Toggle Scratch via Cmd+K again hides Scratch and restores focus to the main layout pane.
        const paletteAgain = await openCommandPalette(page);
        await paletteAgain.getByPlaceholder("Search or run a command").fill("scratch");
        const toggleAgain = paletteAgain.getByRole("option", { name: /Toggle Scratch/ });
        await expect(toggleAgain).toBeVisible();
        await toggleAgain.click();

        await expect(paletteAgain).toBeHidden();
        await expect(scratchSheet).toBeHidden();

        const mainInput = mainPane.getByRole("textbox", { name: "Terminal input" });
        await expect(mainInput).toBeFocused();
        await page.keyboard.type("Z");
        await expect.poll(async () => (await probe()).keys).toContain("5a");
      },
      { cwdKind: "nested-git" },
    );
  });
});

const screenReplySchema = z.object({ text: z.string() });
const listReplySchema = z.object({
  terminals: z.array(z.object({ address: z.string(), name: z.string().nullable().optional() })),
});

function addLinkedWorktree(repoDir: string, worktreeDir: string, branch: string): string {
  execFileSync("git", ["worktree", "add", "-b", branch, worktreeDir], {
    cwd: repoDir,
    stdio: "ignore",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Sigo Fixture",
      GIT_AUTHOR_EMAIL: "fixture@sigo.local",
      GIT_COMMITTER_NAME: "Sigo Fixture",
      GIT_COMMITTER_EMAIL: "fixture@sigo.local",
    },
  });
  return realpathSync(worktreeDir);
}

async function readCoreScreen(socketPath: string, address: string, lines = 80): Promise<string> {
  const reply = await coreRpc(socketPath, "terminal.read", { terminal: address, lines });
  return screenReplySchema.parse(reply.result).text;
}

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
        await page.keyboard.press("Control+Backquote");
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

        await page.keyboard.press("Control+Backquote");
        await expect(scratchSheet).toBeVisible();
        await expect(scratchSheet.getByRole("heading", { name: "Scratch · repo" })).toBeVisible();
        await expect(railRootName).toHaveText("repo");

        // Hide Scratch and dismiss File Peek.
        await page.keyboard.press("Control+Backquote");
        await expect(scratchSheet).toBeHidden();
        await filePeek.click();
        await page.keyboard.press("Escape");
        await expect(filePeek).toBeHidden();

        // B. Focused File pane: both Files rail and Scratch resolve the File pane's worktree (`repo-feature`).
        await paneFile.click();
        await expect(railRootName).toHaveText("repo-feature");

        await page.keyboard.press("Control+Backquote");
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

        await page.keyboard.press("Control+Backquote");
        await expect(scratchSheet).toBeHidden();

        // C. Empty tab / Space: both Files rail and Scratch resolve Space repository (`repo-feature`).
        await page.getByRole("button", { name: /Feature Empty/ }).click();
        await expect(page.getByText("No tabs in this Space yet.")).toBeVisible();
        await expect(railRootName).toHaveText("repo-feature");

        await page.keyboard.press("Control+Backquote");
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

test.describe("SIGO-607: Scratch sheet drag resize, zoom, layering, and motion", () => {
  test("drags the top handle to resize Scratch, persists height across reload, and keeps layout pane PTY untouched", async ({
    page,
  }) => {
    await withScratchWorkbench(
      page,
      async ({ scratchSheet, mainPane, pressToggleScratch, probe, readTerminalFacts }) => {
        const before = await probe();
        const beforeGrid = before.grid;
        const beforeWinches = before.winches ?? 0;

        await pressToggleScratch();
        await expect(scratchSheet).toBeVisible();
        await expect(scratchSheet.locator("footer")).toHaveCount(0);

        // Header buttons expose shortcut tooltips and no bottom footer hint bar exists.
        const openAsPaneButton = scratchSheet.getByRole("button", { name: /Open as pane/ });
        await expect(openAsPaneButton).toHaveAttribute("title", /Open as pane (?:⌘↵|Ctrl\+Enter)/);
        const zoomButton = scratchSheet.getByRole("button", { name: "Zoom Scratch" });
        await expect(zoomButton).toHaveAttribute("aria-pressed", "false");
        await expect(zoomButton).toHaveAttribute(
          "title",
          /Zoom Scratch (?:⇧⌘Enter|Ctrl\+Shift\+Enter)/,
        );
        const hideButton = scratchSheet.getByRole("button", { name: "Hide Scratch" });
        await expect(hideButton).toHaveAttribute("title", /Hide (?:⌃`|Ctrl\+`)/);

        await expect(scratchSheet).toHaveAttribute("data-scratch-address", /.+/);
        const scratchAddress = await scratchSheet.getAttribute("data-scratch-address");
        expect(scratchAddress).toBeTruthy();
        if (!scratchAddress) throw new Error("Missing scratch terminal address");

        await expect
          .poll(async () => {
            const facts = await readTerminalFacts(scratchAddress);
            const rows = facts.size?.rows ?? facts.rows ?? 0;
            return rows >= 5 && rows < beforeGrid[1];
          })
          .toBe(true);
        const initialFacts = await readTerminalFacts(scratchAddress);
        const initialRows = initialFacts.size?.rows ?? initialFacts.rows ?? 0;

        const initialBox = await scratchSheet.boundingBox();
        expect(initialBox).not.toBeNull();
        if (!initialBox) throw new Error("Missing Scratch bounding box");

        const handle = scratchSheet.getByRole("separator", { name: "Resize Scratch" });
        await expect(handle).toBeVisible();
        await expect(handle).toHaveAttribute("aria-orientation", "horizontal");
        const handleBox = await handle.boundingBox();
        expect(handleBox).not.toBeNull();
        if (!handleBox) throw new Error("Missing resize handle bounding box");

        const startX = handleBox.x + handleBox.width / 2;
        const startY = handleBox.y + handleBox.height / 2;
        await page.mouse.move(startX, startY);
        await page.mouse.down();
        await page.mouse.move(startX, startY - 180, { steps: 10 });
        await page.mouse.up();

        const resizedBox = await scratchSheet.boundingBox();
        expect(resizedBox).not.toBeNull();
        if (!resizedBox) throw new Error("Missing resized Scratch bounding box");
        expect(resizedBox.height).toBeGreaterThan(initialBox.height + 140);

        const storedHeight = await page.evaluate(() => localStorage.getItem("sigo:scratch-height"));
        expect(storedHeight).toMatch(/^\d+$/);
        expect(Number(storedHeight)).toBeGreaterThanOrEqual(Math.round(resizedBox.height) - 4);

        // Scratch PTY rows grow to match the taller sheet while the layout pane PTY stays untouched.
        await expect
          .poll(async () => {
            const facts = await readTerminalFacts(scratchAddress);
            return facts.size?.rows ?? facts.rows ?? 0;
          })
          .toBeGreaterThan(initialRows);
        const afterDrag = await probe();
        expect(afterDrag.grid).toEqual(beforeGrid);
        expect(afterDrag.winches ?? 0).toBe(beforeWinches);

        // Reload and summon Scratch again: remembered height is restored.
        await page.reload();
        await expect(mainPane).toBeVisible();
        const reloadedMainInput = mainPane.getByRole("textbox", { name: "Terminal input" });
        await expect(reloadedMainInput).toBeAttached();
        await mainPane.click();
        await expect(reloadedMainInput).toBeFocused();

        await pressToggleScratch();
        await expect(scratchSheet).toBeVisible();
        const reloadedBox = await scratchSheet.boundingBox();
        expect(reloadedBox).not.toBeNull();
        if (!reloadedBox) throw new Error("Missing reloaded Scratch bounding box");
        expect(Math.abs(reloadedBox.height - resizedBox.height)).toBeLessThanOrEqual(2);
      },
      { cwdKind: "nested-git" },
    );
  });

  test("toggles full-grid zoom with Cmd+Shift+Enter and header button without resizing layout panes", async ({
    page,
  }) => {
    await withScratchWorkbench(
      page,
      async ({ scratchSheet, pressToggleScratch, probe, readTerminalFacts }) => {
        const before = await probe();
        const beforeGrid = before.grid;
        const beforeWinches = before.winches ?? 0;

        await pressToggleScratch();
        await expect(scratchSheet).toBeVisible();
        const scratchInput = scratchSheet.getByRole("textbox", { name: "Terminal input" });
        await expect(scratchInput).toBeFocused();

        await expect(scratchSheet).toHaveAttribute("data-scratch-address", /.+/);
        const scratchAddress = await scratchSheet.getAttribute("data-scratch-address");
        expect(scratchAddress).toBeTruthy();
        if (!scratchAddress) throw new Error("Missing scratch terminal address");

        await expect
          .poll(async () => {
            const facts = await readTerminalFacts(scratchAddress);
            const rows = facts.size?.rows ?? facts.rows ?? 0;
            return rows >= 5 && rows < beforeGrid[1];
          })
          .toBe(true);
        const baseFacts = await readTerminalFacts(scratchAddress);
        const baseRows = baseFacts.size?.rows ?? baseFacts.rows ?? 0;
        const baseBox = await scratchSheet.boundingBox();
        expect(baseBox).not.toBeNull();
        if (!baseBox) throw new Error("Missing Scratch bounding box");

        const isApple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.userAgent));
        const zoomKey = isApple ? "Meta+Shift+Enter" : "Control+Shift+Enter";

        // 1. Zoom Scratch via keyboard shortcut while focused inside Scratch.
        await page.keyboard.press(zoomKey);
        await expect(scratchSheet).toHaveAttribute("data-scratch-zoomed", "true");
        await expect(scratchSheet.getByRole("separator", { name: "Resize Scratch" })).toHaveCount(
          0,
        );
        const restoreButton = scratchSheet.getByRole("button", { name: "Restore Scratch" });
        await expect(restoreButton).toHaveAttribute("aria-pressed", "true");
        await expect(restoreButton).toHaveAttribute(
          "title",
          /Restore Scratch (?:⇧⌘Enter|Ctrl\+Shift\+Enter)/,
        );

        const zoomedBox = await scratchSheet.boundingBox();
        expect(zoomedBox).not.toBeNull();
        if (!zoomedBox) throw new Error("Missing zoomed Scratch bounding box");
        expect(zoomedBox.height).toBeGreaterThan(baseBox.height + 300);

        await expect
          .poll(async () => {
            const facts = await readTerminalFacts(scratchAddress);
            return facts.size?.rows ?? facts.rows ?? 0;
          })
          .toBeGreaterThan(baseRows + 10);

        // Underlying layout pane PTY size and SIGWINCH count remain completely unchanged.
        const whileZoomed = await probe();
        expect(whileZoomed.grid).toEqual(beforeGrid);
        expect(whileZoomed.winches ?? 0).toBe(beforeWinches);

        // 2. Restore Scratch via second keyboard shortcut press.
        await page.keyboard.press(zoomKey);
        await expect(scratchSheet).not.toHaveAttribute("data-scratch-zoomed", "true");
        await expect(scratchSheet.getByRole("separator", { name: "Resize Scratch" })).toBeVisible();
        const restoredBox = await scratchSheet.boundingBox();
        expect(restoredBox).not.toBeNull();
        if (!restoredBox) throw new Error("Missing restored Scratch bounding box");
        expect(Math.abs(restoredBox.height - baseBox.height)).toBeLessThanOrEqual(2);

        await expect
          .poll(async () => {
            const facts = await readTerminalFacts(scratchAddress);
            return facts.size?.rows ?? facts.rows ?? 0;
          })
          .toBeLessThanOrEqual(baseRows + 1);

        // 3. Header button also toggles zoom and restore cleanly.
        await scratchSheet.getByRole("button", { name: "Zoom Scratch" }).click();
        await expect(scratchSheet).toHaveAttribute("data-scratch-zoomed", "true");
        await scratchSheet.getByRole("button", { name: "Restore Scratch" }).click();
        await expect(scratchSheet).not.toHaveAttribute("data-scratch-zoomed", "true");

        const afterRestore = await probe();
        expect(afterRestore.grid).toEqual(beforeGrid);
        expect(afterRestore.winches ?? 0).toBe(beforeWinches);
      },
      { cwdKind: "nested-git" },
    );
  });

  test("coexists with File Peek below and Cmd+K above, keeps Scratch open on upper-pane click, and forwards Esc to shell", async ({
    page,
  }) => {
    await withScratchWorkbench(
      page,
      async ({ scratchSheet, mainPane, pressToggleScratch, probe, readTerminalScreen }) => {
        // 1. Open Files rail and open README.md in File Peek.
        await page.getByRole("button", { name: "Show files" }).click();
        const filesRail = page.getByRole("complementary", { name: "Files" });
        await expect(filesRail.getByRole("treeitem", { name: "README.md" })).toBeVisible();
        await filesRail.getByRole("treeitem", { name: "README.md" }).click();
        const filePeek = page.locator('[data-slot="file-peek"]');
        await expect(filePeek).toBeVisible();

        // 2. Open Scratch while File Peek is open: both stay visible and Scratch layers above File Peek.
        await pressToggleScratch();
        await expect(scratchSheet).toBeVisible();
        await expect(filePeek).toBeVisible();

        const scratchBox = await scratchSheet.boundingBox();
        const peekBox = await filePeek.boundingBox();
        expect(scratchBox).not.toBeNull();
        expect(peekBox).not.toBeNull();
        if (!scratchBox || !peekBox) throw new Error("Missing overlay bounding boxes");

        const overlapX = Math.max(scratchBox.x, peekBox.x) + 40;
        const overlapY = Math.max(scratchBox.y, peekBox.y) + 40;
        const topAtOverlap = await page.evaluate(
          ({ x, y }) => {
            const hit = document.elementFromPoint(x, y);
            return Boolean(hit?.closest("[data-scratch-sheet]"));
          },
          { x: overlapX, y: overlapY },
        );
        expect(topAtOverlap).toBe(true);

        // 3. Pressing Esc inside Scratch reaches the Scratch shell and closes neither Scratch nor File Peek.
        await expect(scratchSheet).toHaveAttribute("data-scratch-address", /.+/);
        const scratchAddress = await scratchSheet.getAttribute("data-scratch-address");
        expect(scratchAddress).toBeTruthy();
        if (!scratchAddress) throw new Error("Missing scratch terminal address");
        const scratchInput = scratchSheet.getByRole("textbox", { name: "Terminal input" });
        await expect(scratchInput).toBeFocused();

        await page.keyboard.type(
          'python3 -c \'import sys,tty,termios; fd=sys.stdin.fileno(); old=termios.tcgetattr(fd); tty.setraw(fd); print("ESC_WAIT"+"_READY",flush=True); b=sys.stdin.buffer.read(1); termios.tcsetattr(fd,termios.TCSADRAIN,old); print("SIGO_ESC="+b.hex())\'',
        );
        await page.keyboard.press("Enter");
        await expect
          .poll(() => readTerminalScreen(scratchAddress), { timeout: 10_000 })
          .toContain("ESC_WAIT_READY");
        await page.keyboard.press("Escape");
        await expect
          .poll(() => readTerminalScreen(scratchAddress), { timeout: 10_000 })
          .toContain("SIGO_ESC=1b");
        await expect(scratchSheet).toBeVisible();
        await expect(filePeek).toBeVisible();

        // 4. Close File Peek, then click the upper pane: focus transfers without closing Scratch.
        await filePeek.getByRole("button", { name: "Close peek" }).click();
        await expect(filePeek).toBeHidden();
        await expect(scratchSheet).toBeVisible();

        const mainBox = await mainPane.boundingBox();
        expect(mainBox).not.toBeNull();
        if (!mainBox) throw new Error("Missing main pane bounding box");
        await page.mouse.click(mainBox.x + 80, mainBox.y + 80);
        await expect(scratchSheet).toBeVisible();
        await expect(mainPane.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
        await page.keyboard.type("X");
        await expect.poll(async () => (await probe()).keys).toContain("58");

        // 5. Open Cmd+K above Scratch (zoomed so they directly overlap): Cmd+K layers above Scratch and Esc closes only Cmd+K.
        await scratchSheet.getByRole("button", { name: "Zoom Scratch" }).click();
        await expect(scratchSheet).toHaveAttribute("data-scratch-zoomed", "true");
        await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
        const palette = page.locator("[data-command-palette]");
        await expect(palette).toBeVisible();
        const paletteBox = await palette.boundingBox();
        expect(paletteBox).not.toBeNull();
        if (!paletteBox) throw new Error("Missing command palette bounding box");
        await expect
          .poll(() =>
            page.evaluate(
              ({ x, y }) => {
                const hit = document.elementFromPoint(x, y);
                return Boolean(hit?.closest("[data-command-palette]"));
              },
              { x: paletteBox.x + paletteBox.width / 2, y: paletteBox.y + 40 },
            ),
          )
          .toBe(true);
        await page.keyboard.press("Escape");
        await expect(palette).toBeHidden();
        await expect(scratchSheet).toBeVisible();
      },
      { cwdKind: "nested-git" },
    );
  });

  test("skips entrance/exit transitions under reduced motion and animates cleanly under default motion", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await withScratchWorkbench(
      page,
      async ({ scratchSheet, pressToggleScratch }) => {
        await pressToggleScratch();
        await expect(scratchSheet).toBeVisible();
        const surface = scratchSheet.locator('[data-slot="scratch-sheet-surface"]');
        const reducedStyle = await surface.evaluate((el) => {
          const computed = getComputedStyle(el);
          return { opacity: computed.opacity, transform: computed.transform };
        });
        expect(reducedStyle).toEqual({ opacity: "1", transform: "none" });
        await pressToggleScratch();
        await expect(scratchSheet).toHaveCount(0);

        // Switch to default motion preference: sheet enters and exits cleanly via motion tokens.
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await pressToggleScratch();
        await expect(scratchSheet).toBeVisible();
        await expect
          .poll(() =>
            surface.evaluate((el) => {
              const computed = getComputedStyle(el);
              return { opacity: computed.opacity, transform: computed.transform };
            }),
          )
          .toEqual({ opacity: "1", transform: "none" });
        await pressToggleScratch();
        await expect(scratchSheet).toHaveCount(0);
      },
      { cwdKind: "nested-git" },
    );
  });
});

test.describe("SIGO-611: Scratch exit removal and Open as pane promotion", () => {
  test("typing exit hides Scratch without Finished state, removes it from core, restores focus, and starts a fresh shell at root on next summon", async ({
    page,
  }) => {
    await withScratchWorkbench(
      page,
      async ({
        files,
        scratchSheet,
        mainPane,
        pressToggleScratch,
        probe,
        readTerminalScreen,
        listCoreTerminals,
      }) => {
        const before = await probe();
        const beforeGrid = before.grid;
        const beforeWinches = before.winches ?? 0;

        // 1. Summon Scratch and navigate into a subdirectory so we can verify the post-exit Scratch starts fresh at root.
        await pressToggleScratch();
        await expect(scratchSheet).toBeVisible();
        await expect(scratchSheet).toHaveAttribute("data-scratch-address", /.+/);
        const firstAddress = await scratchSheet.getAttribute("data-scratch-address");
        expect(firstAddress).toBeTruthy();
        if (!firstAddress) throw new Error("Missing first Scratch address");

        const scratchInput = scratchSheet.getByRole("textbox", { name: "Terminal input" });
        await expect(scratchInput).toBeFocused();
        await page.keyboard.type('cd apps/web/src && echo "BEFORE_EXIT_611=$(pwd)"');
        await page.keyboard.press("Enter");
        await expect
          .poll(() => readTerminalScreen(firstAddress), { timeout: 10_000 })
          .toContain(`BEFORE_EXIT_611=${files.nestedDir}`);

        // 2. Exit the shell: sheet hides immediately with no Finished screen, focus returns to main pane, and core removes the terminal.
        await page.keyboard.type("exit");
        await page.keyboard.press("Enter");

        await expect(scratchSheet).toBeHidden({ timeout: 10_000 });
        await expect(page.getByText(/Finished|Process exited/)).toHaveCount(0);

        // Verify via terminal.list({ all: true }) (same RPC as `hc ls --all`) that the exited Scratch is gone from core.
        await expect
          .poll(async () => (await listCoreTerminals()).some((t) => t.address === firstAddress), {
            timeout: 10_000,
          })
          .toBe(false);

        // Focus returned to the main pane and its PTY remained untouched throughout.
        const mainInput = mainPane.getByRole("textbox", { name: "Terminal input" });
        await expect(mainInput).toBeFocused();
        await page.keyboard.type("E");
        await expect.poll(async () => (await probe()).keys).toContain("45");
        const afterExit = await probe();
        expect(afterExit.grid).toEqual(beforeGrid);
        expect(afterExit.winches ?? 0).toBe(beforeWinches);

        // 3. Summoning again launches a brand-new Scratch terminal starting at the Git root.
        await pressToggleScratch();
        await expect(scratchSheet).toBeVisible();
        await expect(scratchSheet).toHaveAttribute("data-scratch-address", /.+/);
        const secondAddress = await scratchSheet.getAttribute("data-scratch-address");
        expect(secondAddress).toBeTruthy();
        expect(secondAddress).not.toBe(firstAddress);
        if (!secondAddress) throw new Error("Missing second Scratch address");

        await expect(scratchSheet.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
        await page.keyboard.type('echo "FRESH_ROOT_611=$(pwd)"');
        await page.keyboard.press("Enter");
        await expect
          .poll(() => readTerminalScreen(secondAddress), { timeout: 10_000 })
          .toContain(`FRESH_ROOT_611=${files.repoDir}`);
        expect(await readTerminalScreen(secondAddress)).not.toContain(files.nestedDir);
      },
      { cwdKind: "nested-git" },
    );
  });

  test("Open as pane via Cmd+Enter and header button promotes Scratch with a single split resize, exposes it in Cmd+K, and spawns a fresh Scratch next", async ({
    page,
  }) => {
    await withScratchWorkbench(
      page,
      async ({
        scratchSheet,
        mainPane,
        pressToggleScratch,
        probe,
        readTerminalFacts,
        readTerminalScreen,
      }) => {
        const before = await probe();
        const beforeGrid = before.grid;
        const beforeWinches = before.winches ?? 0;

        // 1. Summon Scratch and give it a unique title and output marker.
        await pressToggleScratch();
        await expect(scratchSheet).toBeVisible();
        await expect(scratchSheet).toHaveAttribute("data-scratch-address", /.+/);
        const firstAddress = await scratchSheet.getAttribute("data-scratch-address");
        expect(firstAddress).toBeTruthy();
        if (!firstAddress) throw new Error("Missing first Scratch address");

        const scratchInput = scratchSheet.getByRole("textbox", { name: "Terminal input" });
        await expect(scratchInput).toBeFocused();
        await page.keyboard.type(
          "printf '\\033]0;SIGO_PROMOTED_611\\007' && echo PROMOTED_MARKER_\"\"611",
        );
        await page.keyboard.press("Enter");
        await expect
          .poll(() => readTerminalScreen(firstAddress), { timeout: 10_000 })
          .toContain("PROMOTED_MARKER_611");

        // Confirm Open as pane button is enabled and main pane still has zero resizes while Scratch is open.
        const openAsPaneButton = scratchSheet.getByRole("button", { name: /Open as pane/ });
        await expect(openAsPaneButton).toBeEnabled();
        expect((await probe()).winches ?? 0).toBe(beforeWinches);

        // 2. Promote Scratch to a layout pane via Cmd+Enter (Ctrl+Enter on non-Apple).
        const isApple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.userAgent));
        const pinShortcut = isApple ? "Meta+Enter" : "Control+Enter";
        const mainKeysBeforePin = (await probe()).keys;
        await page.keyboard.press(pinShortcut);

        await expect(scratchSheet).toBeHidden({ timeout: 10_000 });
        const panes = page.locator("[data-layout-pane]");
        await expect(panes).toHaveCount(2, { timeout: 10_000 });

        // Verify the promoted pane sits to the right of main-pane and receives focus directly.
        const mainBox = await mainPane.boundingBox();
        const promotedPane = panes.nth(1);
        const promotedBox = await promotedPane.boundingBox();
        expect(mainBox).not.toBeNull();
        expect(promotedBox).not.toBeNull();
        if (!mainBox || !promotedBox) throw new Error("Missing split pane bounding boxes");
        expect(promotedBox.x).toBeGreaterThan(mainBox.x);

        const promotedScreen = promotedPane.getByRole("region", { name: "Terminal screen" });
        await expect(promotedScreen).toBeFocused({ timeout: 10_000 });
        await promotedPane.click();
        await expect(promotedPane.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
        await page.keyboard.type('echo AFTER_PROMOTE_""611');
        await page.keyboard.press("Enter");
        await expect
          .poll(() => readTerminalScreen(firstAddress), { timeout: 10_000 })
          .toContain("AFTER_PROMOTE_611");
        expect((await probe()).keys).toBe(mainKeysBeforePin);

        // Verify sigo.scratch label was cleared in core and the original pane had EXACTLY ONE split resize (zero extra resizes).
        await expect
          .poll(async () => (await readTerminalFacts(firstAddress)).labels?.["sigo.scratch"])
          .toBeUndefined();
        await expect
          .poll(async () => (await probe()).grid[0], { timeout: 10_000 })
          .toBeLessThan(beforeGrid[0]);
        const afterSplit = await probe();
        expect(afterSplit.grid[0]).toBeLessThan(beforeGrid[0]);
        expect(afterSplit.winches ?? 0).toBe(beforeWinches + 1);

        // 3. Promoted terminal now appears in Cmd+K terminal list.
        const palette = await openCommandPalette(page);
        await palette.getByPlaceholder("Search or run a command").fill("SIGO_PROMOTED_611");
        await expect(palette.getByRole("option", { name: /SIGO_PROMOTED_611/ })).toBeVisible({
          timeout: 10_000,
        });
        // Esc clears the query first, then closes (ADR-0065).
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await expect(palette).toBeHidden();

        // 4. Next summon for the same root creates a brand-new Scratch, and the header Open as pane button also promotes cleanly.
        await mainPane.click();
        await expect(mainPane.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
        const beforeSecondSplit = await probe();
        const secondBeforeWinches = beforeSecondSplit.winches ?? 0;

        await pressToggleScratch();
        await expect(scratchSheet).toBeVisible();
        await expect(scratchSheet).toHaveAttribute("data-scratch-address", /.+/);
        const secondAddress = await scratchSheet.getAttribute("data-scratch-address");
        expect(secondAddress).toBeTruthy();
        expect(secondAddress).not.toBe(firstAddress);
        if (!secondAddress) throw new Error("Missing second Scratch address");

        await scratchSheet.getByRole("button", { name: /Open as pane/ }).click();
        await expect(scratchSheet).toBeHidden({ timeout: 10_000 });
        await expect(panes).toHaveCount(3, { timeout: 10_000 });
        await expect
          .poll(async () => (await readTerminalFacts(secondAddress)).labels?.["sigo.scratch"])
          .toBeUndefined();
        await expect
          .poll(async () => (await probe()).grid[0], { timeout: 10_000 })
          .toBeLessThan(beforeSecondSplit.grid[0]);
        expect((await probe()).winches ?? 0).toBe(secondBeforeWinches + 1);
      },
      { cwdKind: "nested-git" },
    );
  });
});
