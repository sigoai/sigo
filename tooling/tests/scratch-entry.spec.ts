import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { startCoreFaultProxy, type CoreFaultProxy } from "./core-fault-fixture.ts";
import { cleanUp, coreRpc, layoutRpc, readProbe, startCore } from "./core-fixture.ts";
import { createFilesRepoFixture, type FilesRepoFixture } from "./files-repo-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { withScratchWorkbench } from "./scratch-fixture.ts";

const hc = process.env.SIGO_TEST_HC;
test.skip(!hc, "Requires an isolated real hc");

if (process.env.SIGO_SCRATCH_CAPTURE_DIR) {
  test.use({ deviceScaleFactor: 2, colorScheme: "dark" });
}

const coreScreenSchema = z.object({ text: z.string() });

async function maybeCapture(page: Page, name: string): Promise<void> {
  const dir = process.env.SIGO_SCRATCH_CAPTURE_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`) });
}

test.describe("Scratch entry, running dot, offline, and core-lost states (SIGO-608)", () => {
  test("clicks tab-strip Scratch button to toggle with pressed state, shows running dot for foreground command while hidden, and clears dot on exit", async ({
    page,
  }) => {
    await withScratchWorkbench(
      page,
      async ({ root, scratchSheet, mainPane, probe, readTerminalScreen }) => {
        const before = await probe();
        const beforeGrid = before.grid;
        const beforeWinches = before.winches ?? 0;

        const toggle = page.locator(".workbench-tabs [data-scratch-toggle]");
        await expect(toggle).toBeVisible();
        await expect(toggle).toHaveAttribute("aria-label", "Scratch");
        await expect(toggle).toHaveAttribute("aria-pressed", "false");
        await expect(toggle).toHaveText("Scratch");
        await expect(toggle).toHaveAttribute("title", /^Scratch (?:⌃`|Ctrl\+`)$/);
        await expect(toggle.locator("[data-scratch-running-dot]")).toHaveCount(0);

        await maybeCapture(page, "scratch-hidden.dark");

        // 1. Clicking the entry opens Scratch and marks the button pressed.
        await toggle.click();
        await expect(scratchSheet).toBeVisible();
        await expect(toggle).toHaveAttribute("aria-pressed", "true");
        const scratchInput = scratchSheet.getByRole("textbox", { name: "Terminal input" });
        await expect(scratchInput).toBeFocused();

        const scratchAddress = await scratchSheet.getAttribute("data-scratch-address");
        expect(scratchAddress).toBeTruthy();
        if (!scratchAddress) throw new Error("Missing scratch terminal address");

        // 2. Start a long-running foreground task (`sleep 100`) and record its exact PID so we can terminate it cleanly while Scratch stays hidden.
        const pidFile = join(root, "sleep.pid");
        await page.keyboard.type(`sh -c 'echo $$ > "${pidFile}"; exec sleep 100'`);
        await page.keyboard.press("Enter");
        await expect
          .poll(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim().length > 0, {
            timeout: 10_000,
          })
          .toBe(true);
        const taskPid = Number(readFileSync(pidFile, "utf8").trim());
        expect(Number.isInteger(taskPid) && taskPid > 0).toBe(true);

        // While Scratch is open, the running dot is not shown (button shows pressed state instead).
        await expect(toggle.locator("[data-scratch-running-dot]")).toHaveCount(0);

        // 3. Click the entry to hide Scratch: running dot appears on the icon while `sleep 100` runs.
        await toggle.click();
        await expect(scratchSheet).toBeHidden();
        await expect(toggle).toHaveAttribute("aria-pressed", "false");
        await expect(toggle.locator("[data-scratch-running-dot]")).toBeVisible({ timeout: 10_000 });
        await expect(toggle).toHaveAttribute("data-running", "true");

        await page.mouse.move(0, 0);
        await maybeCapture(page, "scratch-running-dot.dark");

        // 4. End the foreground task while Scratch remains hidden: running dot disappears as the root shell resumes foreground.
        process.kill(taskPid, "SIGTERM");
        await expect(toggle.locator("[data-scratch-running-dot]")).toHaveCount(0, {
          timeout: 10_000,
        });
        await expect(toggle).not.toHaveAttribute("data-running", "true");

        // 5. Child shell script (`sh -c '...; read _'` where foreground process is `sh` itself, program.key === "shell") also shows the running dot.
        await toggle.click();
        await expect(scratchSheet).toBeVisible();
        await expect(scratchInput).toBeFocused();
        const childShellPidFile = join(root, "child-shell.pid");
        await page.keyboard.type(`sh -c 'echo $$ > "${childShellPidFile}"; read _'`);
        await page.keyboard.press("Enter");
        await expect
          .poll(
            () =>
              existsSync(childShellPidFile) &&
              readFileSync(childShellPidFile, "utf8").trim().length > 0,
            { timeout: 10_000 },
          )
          .toBe(true);
        const childShellPid = Number(readFileSync(childShellPidFile, "utf8").trim());
        expect(Number.isInteger(childShellPid) && childShellPid > 0).toBe(true);

        await toggle.click();
        await expect(scratchSheet).toBeHidden();
        await expect(toggle.locator("[data-scratch-running-dot]")).toBeVisible({ timeout: 10_000 });
        await expect(toggle).toHaveAttribute("data-running", "true");

        process.kill(childShellPid, "SIGTERM");
        await expect(toggle.locator("[data-scratch-running-dot]")).toHaveCount(0, {
          timeout: 10_000,
        });
        await expect(toggle).not.toHaveAttribute("data-running", "true");

        // Layout pane PTY grid and SIGWINCH count remained completely untouched.
        const after = await probe();
        expect(after.grid).toEqual(beforeGrid);
        expect(after.winches ?? 0).toBe(beforeWinches);

        // Sanity check that Scratch stayed alive and reusable after the task ended.
        await toggle.click();
        await expect(scratchSheet).toBeVisible();
        await expect(scratchSheet).toHaveAttribute("data-scratch-address", scratchAddress);
        await expect(scratchInput).toBeFocused();
        await page.keyboard.type('echo "SIGO_608""_REUSED"');
        await page.keyboard.press("Enter");
        await expect
          .poll(() => readTerminalScreen(scratchAddress), { timeout: 10_000 })
          .toContain("SIGO_608_REUSED");
        await toggle.click();
        await expect(scratchSheet).toBeHidden();
        await expect(mainPane.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
      },
      { cwdKind: "nested-git" },
    );
  });

  test("dims and disables Scratch entry with Computer offline tooltip and stable tab-strip layout when computer goes offline", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const root = mkdtempSync("/tmp/sigo-scratch-offline-");
    let files: FilesRepoFixture | undefined;
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let env: LocalEnvironment | undefined;
    try {
      files = createFilesRepoFixture();
      core = await startCore(join(root, "core"), "scratch-offline-pane", undefined, {
        probeCwd: files.nestedDir,
      });
      expect(
        (
          await layoutRpc(core.socketPath, "doc.set", {
            version: 0,
            value: {
              spaces: [
                {
                  id: "scratch-space",
                  name: "Scratch Space",
                  folder: files.nestedDir,
                  tabs: [
                    {
                      id: "scratch-tab",
                      name: "Scratch Tab",
                      root: { id: "main-pane", type: "block", content: { terminal: "t7" } },
                    },
                  ],
                },
              ],
            },
          })
        ).result,
      ).toEqual({ version: 1 });

      env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      await page.setViewportSize({ width: 1440, height: 900 });
      await env.signIn(page);
      await page.goto(env.href);

      const mainPane = page.locator('[data-layout-pane="main-pane"]');
      await expect(mainPane).toBeVisible();
      const tabBar = page.locator(".workbench-tabs");
      const toggle = tabBar.locator("[data-scratch-toggle]");
      await expect(toggle).toBeVisible();
      await expect(toggle).toBeEnabled();

      const onlineBox = await toggle.boundingBox();
      const onlineTabBarBox = await tabBar.boundingBox();
      const onlineText = await toggle.textContent();
      expect(onlineBox).not.toBeNull();
      expect(onlineTabBarBox).not.toBeNull();

      // Stop Host daemon to put the computer offline while preserving the loaded workbench layout.
      await env.hostDaemon.stop();

      await expect(toggle).toBeDisabled({ timeout: 15_000 });
      await expect(toggle).toHaveAttribute("aria-disabled", "true");
      await expect(toggle).toHaveAttribute("title", "Computer offline");
      await expect(toggle).toHaveAttribute("aria-label", "Scratch, Computer offline");
      await expect(toggle.locator("[data-scratch-running-dot]")).toHaveCount(0);
      expect(await toggle.evaluate((el) => getComputedStyle(el).opacity)).toBe("0.5");
      // The visible label stays the same offline, and layout coordinates do not shift.
      expect(await toggle.textContent()).toBe(onlineText);
      const offlineBox = await toggle.boundingBox();
      const offlineTabBarBox = await tabBar.boundingBox();
      expect(offlineBox).toEqual(onlineBox);
      expect(offlineTabBarBox).toEqual(onlineTabBarBox);

      await maybeCapture(page, "scratch-offline.dark");
    } finally {
      await cleanUp(
        () => env?.dispose(),
        () => core?.stop(),
        () => files?.cleanup(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });

  test("shows core-lost state over open Scratch sheet with opaque frame, dimmed non-interactive contents, disabled input, and floating core-lost notice above Scratch", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const root = mkdtempSync("/tmp/sigo-scratch-core-lost-");
    let files: FilesRepoFixture | undefined;
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let proxy: CoreFaultProxy | undefined;
    let env: LocalEnvironment | undefined;
    try {
      files = createFilesRepoFixture();
      core = await startCore(
        join(root, "core"),
        "scratch-core-lost-pane",
        join(root, "upstream.sock"),
        { probeCwd: files.nestedDir },
      );
      expect(
        (
          await layoutRpc(core.socketPath, "doc.set", {
            version: 0,
            value: {
              spaces: [
                {
                  id: "scratch-space",
                  name: "Scratch Space",
                  folder: files.nestedDir,
                  tabs: [
                    {
                      id: "scratch-tab",
                      name: "Scratch Tab",
                      root: { id: "main-pane", type: "block", content: { terminal: "t7" } },
                    },
                  ],
                },
              ],
            },
          })
        ).result,
      ).toEqual({ version: 1 });

      proxy = await startCoreFaultProxy(core.socketPath, join(root, "proxy.sock"));
      env = await startLocalEnvironment({ root, coreSocket: proxy.socketPath });
      await page.setViewportSize({ width: 1440, height: 900 });
      await env.signIn(page);
      await page.goto(env.href);

      const mainPane = page.locator('[data-layout-pane="main-pane"]');
      await expect(mainPane).toBeVisible();
      await mainPane.click();
      const monitor = core.monitor;
      if (!monitor) throw new Error("Missing real-core probe monitor");
      await expect.poll(async () => (await readProbe(monitor))?.grid[0] ?? 0).toBeGreaterThan(80);

      // Open Scratch via the tab-strip entry and confirm live shell output.
      const toggle = page.locator(".workbench-tabs [data-scratch-toggle]");
      await toggle.click();
      const scratchSheet = page.locator("[data-scratch-sheet]");
      await expect(scratchSheet).toBeVisible();
      const scratchInput = scratchSheet.getByRole("textbox", { name: "Terminal input" });
      await expect(scratchInput).toBeFocused();
      const scratchAddress = await scratchSheet.getAttribute("data-scratch-address");
      expect(scratchAddress).toBeTruthy();
      if (!scratchAddress) throw new Error("Missing scratch terminal address");

      const coreSocket = core.socketPath;
      const readScratchScreen = async () => {
        const reply = await coreRpc(coreSocket, "terminal.read", {
          terminal: scratchAddress,
          lines: 50,
        });
        return coreScreenSchema.parse(reply.result).text;
      };

      await page.keyboard.type("echo SIGO_608_BEFORE_LOSS");
      await page.keyboard.press("Enter");
      await expect.poll(readScratchScreen, { timeout: 10_000 }).toContain("SIGO_608_BEFORE_LOSS");

      // Freeze and drop Host daemon -> core connections to trigger DeskStateCoreLost.
      await page.clock.install();
      proxy.setFreezeControl(true);
      proxy.closeAllConnections();

      const lostCard = page.locator('[data-slot="desktop-core-lost"]');
      await expect(page.getByRole("status").filter({ hasText: /^Reconnecting…$/ })).toHaveCount(1, {
        timeout: 20_000,
      });
      await page.clock.fastForward(30_000);
      await expect(lostCard).toBeVisible();

      // The sheet frame stays opaque while its terminal dims and ignores input.
      await expect(scratchSheet).toBeVisible();
      const scratchContent = scratchSheet.locator(".scratch-sheet-content");
      await expect(scratchSheet).toHaveCSS("opacity", "1");
      await expect(scratchContent).toHaveCSS("opacity", "0.75");
      await expect(scratchContent).toHaveCSS("pointer-events", "none");
      await expect(scratchContent).toHaveAttribute("inert", "");
      const sheetZIndex = await scratchSheet.evaluate((el) => Number(getComputedStyle(el).zIndex));

      // The tab-strip Scratch entry stays readable while its button is disabled.
      const entryWrap = page.locator('[data-slot="scratch-entry"]');
      await expect(entryWrap).toHaveCSS("opacity", "1");
      await expect(entryWrap.getByRole("button")).toBeDisabled();

      // Floating core-lost card stacks above Scratch (z-40 > z-35) and is unobstructed.
      const cardZIndex = await lostCard.evaluate((el) => Number(getComputedStyle(el).zIndex));
      expect(cardZIndex).toBeGreaterThan(sheetZIndex);
      const cardBox = await lostCard.boundingBox();
      expect(cardBox).not.toBeNull();
      if (cardBox) {
        const topHitInCard = await page.evaluate(
          ({ x, y }) => {
            const hit = document.elementFromPoint(x, y);
            return Boolean(hit?.closest('[data-slot="desktop-core-lost"]'));
          },
          { x: cardBox.x + cardBox.width / 2, y: cardBox.y + cardBox.height / 2 },
        );
        expect(topHitInCard).toBe(true);
      }

      // Keyboard input while core is lost is disabled and never reaches the Scratch terminal.
      await expect(scratchSheet.locator("textarea")).toHaveAttribute("inert", "");
      await page.keyboard.type("echo SHOULD_NOT_SEND");
      await page.keyboard.press("Enter");

      await maybeCapture(page, "scratch-core-lost.dark");

      // Unfreeze core: core-lost banner clears, Scratch recovers without replaying blocked keys.
      proxy.setFreezeControl(false);
      await expect(lostCard).toHaveCount(0, { timeout: 25_000 });
      await expect(page.locator(".workbench-shell")).not.toHaveAttribute("data-core", "lost");
      expect(await readScratchScreen()).not.toContain("SHOULD_NOT_SEND");
    } finally {
      await cleanUp(
        () => env?.dispose(),
        () => proxy?.stop(),
        () => core?.stop(),
        () => files?.cleanup(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
});
