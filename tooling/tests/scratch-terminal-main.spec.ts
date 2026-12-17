import { expect, test } from "@playwright/test";

import { coreRpc } from "./core-fixture.ts";
import { withScratchWorkbench } from "./scratch-fixture.ts";
import { openCommandPalette } from "./scratch-terminal-fixture.ts";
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

          // Fuzzy matching may surface Commands (e.g. `t8` in "Select tab 8") or an unrelated regular terminal
          // whose computer hostname happens to contain the address letters (e.g. `sat12-...-58...`), but never
          // the Scratch terminal itself.
          await input.fill(scratchAddress);
          const matchingTerminals = palette.locator('[data-kind="terminal"]');
          await expect(
            matchingTerminals.filter({
              hasText: new RegExp(`(?:\\b${scratchAddress}\\b|SIGO_SCRATCH_UNIQUE_605)`),
            }),
          ).toHaveCount(0);
          for (const text of await matchingTerminals.allTextContents()) {
            expect(text).toContain("scratch-main-pane");
          }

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

        // 1. Search "scratch" in Cmd+K and verify Toggle Scratch appears with its Cmd+J / Ctrl+` shortcut hint.
        const palette = await openCommandPalette(page);
        const searchInput = palette.getByPlaceholder("Search or run a command");
        await searchInput.fill("scratch");

        const toggleOption = palette.getByRole("option", { name: /Toggle Scratch/ });
        await expect(toggleOption).toBeVisible();
        await expect(toggleOption).not.toHaveAttribute("aria-disabled", "true");
        await expect(toggleOption).toContainText(/(?:⌘J|Ctrl\+`)/);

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
