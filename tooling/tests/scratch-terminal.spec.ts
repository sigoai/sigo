import { expect, test } from "@playwright/test";

import { withScratchWorkbench } from "./scratch-fixture.ts";
import { openCommandPalette } from "./scratch-terminal-fixture.ts";
const hc = process.env.SIGO_TEST_HC;
test.skip(!hc, "Requires an isolated real hc");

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
        await expect(hideButton).toHaveAttribute("title", /Hide (?:⌘J|Ctrl\+`)/);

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
      async ({ scratchSheet, mainPane, probe, readTerminalScreen }) => {
        // 1. Open Files rail and open README.md in File Peek.
        await page.getByRole("button", { name: "Show files" }).click();
        const filesRail = page.getByRole("complementary", { name: "Files" });
        await expect(filesRail.getByRole("treeitem", { name: "README.md" })).toBeVisible();
        await filesRail.getByRole("treeitem", { name: "README.md" }).click();
        const filePeek = page.locator('[data-slot="file-peek"]');
        await expect(filePeek).toBeVisible();

        // 2. Open Scratch from Create while File Peek is open and verify the two layers coexist.
        await page.locator(".workbench-tabs").getByRole("button", { name: "Create" }).click();
        await page.getByRole("menuitem", { name: "New Scratch Terminal" }).click();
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
