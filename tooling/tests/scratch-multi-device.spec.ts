import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { z } from "zod";

import { SCRATCH_TERMINAL_LABEL } from "../../contexts/terminals/src/contract.ts";
import {
  captureScreen,
  coreRpc,
  layoutRpc,
  readProbe,
  startCore,
  type ProbeReading,
} from "./core-fixture.ts";
import { createFilesRepoFixture, type FilesRepoFixture } from "./files-repo-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { terminalCanvas } from "./scene-fixture.ts";
import { TOGGLE_SCRATCH_KEY } from "./scratch-chord.ts";

const hc = process.env.SIGO_TEST_HC;
test.skip(!hc, "Requires an isolated real hc");
test.setTimeout(120_000);

const coreTerminalFactsSchema = z.object({
  address: z.string(),
  state: z.enum(["live", "finished"]),
  cwd: z.string().optional(),
  cols: z.number().int().optional(),
  rows: z.number().int().optional(),
  size: z.object({ cols: z.number().int(), rows: z.number().int() }).optional(),
  labels: z.record(z.string(), z.string()).optional(),
});

const coreScreenSchema = z.object({
  text: z.string(),
});

const coreListSchema = z.object({
  terminals: z.array(coreTerminalFactsSchema),
});

type CoreTerminalFacts = z.infer<typeof coreTerminalFactsSchema>;
type ScreenReader = Awaited<ReturnType<typeof captureScreen>>;

interface DeviceHandle {
  readonly page: Page;
  readonly mainPane: Locator;
  readonly mainInput: Locator;
  readonly scratchSheet: Locator;
  readonly scratchInput: Locator;
  readonly screen: ScreenReader;
  readonly pressToggleScratch: () => Promise<void>;
  readonly focusMainPane: () => Promise<void>;
}

interface MultiDeviceScratchFixture {
  readonly files: FilesRepoFixture;
  readonly deviceA: DeviceHandle;
  readonly deviceB: DeviceHandle;
  readonly probe: () => Promise<ProbeReading>;
  readonly readTerminalFacts: (address: string) => Promise<CoreTerminalFacts>;
  readonly readTerminalScreen: (address: string, lines?: number) => Promise<string>;
  readonly listCoreTerminals: () => Promise<CoreTerminalFacts[]>;
}

function makeDeviceHandle(page: Page, screen: ScreenReader): DeviceHandle {
  const mainPane = page.locator('[data-layout-pane="main-pane"]');
  const mainInput = mainPane.getByRole("textbox", { name: "Terminal input" });
  const scratchSheet = page.locator("[data-scratch-sheet]");
  const scratchInput = scratchSheet.getByRole("textbox", { name: "Terminal input" });
  return {
    page,
    mainPane,
    mainInput,
    scratchSheet,
    scratchInput,
    screen,
    pressToggleScratch: () => page.keyboard.press(TOGGLE_SCRATCH_KEY),
    async focusMainPane() {
      await mainPane.click();
      await expect(mainInput).toBeFocused();
    },
  };
}

/**
 * Real-core linked environment with two distinct browser contexts:
 * - Device A: Local workbench (`signInLocal`, holder `{ kind: "computer" }`, wide 1440x900 viewport)
 * - Device B: Trusted browser over Relay (`signIn` + `remoteHref`, distinct device holder, narrow 800x640 viewport)
 */
async function withMultiDeviceScratch(
  browser: Browser,
  pageA: Page,
  exercise: (fixture: MultiDeviceScratchFixture) => Promise<void>,
): Promise<void> {
  const root = mkdtempSync("/tmp/sigo-scratch-multi-");
  const contextB = await browser.newContext({ viewport: { width: 800, height: 640 } });
  let files: FilesRepoFixture | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  try {
    files = createFilesRepoFixture();
    core = await startCore(join(root, "core"), "scratch-shared-pane", undefined, {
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

    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });

    await pageA.setViewportSize({ width: 1440, height: 900 });
    const pageB = await contextB.newPage();

    const [screenA, screenB] = await Promise.all([captureScreen(pageA), captureScreen(pageB)]);

    const localHref = await linked.signInLocal(pageA);
    await linked.signIn(pageB);
    await Promise.all([pageA.goto(localHref), pageB.goto(linked.remoteHref)]);
    await linked.confirmDevices(pageA, pageB);

    const deviceA = makeDeviceHandle(pageA, screenA);
    const deviceB = makeDeviceHandle(pageB, screenB);

    await Promise.all([
      expect(deviceA.mainPane).toBeVisible({ timeout: 20_000 }),
      expect(deviceB.mainPane).toBeVisible({ timeout: 20_000 }),
    ]);
    await Promise.all([
      expect(deviceA.mainInput).toBeAttached({ timeout: 20_000 }),
      expect(deviceB.mainInput).toBeAttached({ timeout: 20_000 }),
    ]);

    const coreSocket = core.socketPath;
    const monitor = core.monitor;
    if (!monitor) throw new Error("Missing real-core probe monitor");

    const probe = async () => {
      const reading = await readProbe(monitor);
      if (!reading) throw new Error("Probe reading unavailable");
      return reading;
    };

    await exercise({
      files,
      deviceA,
      deviceB,
      probe,
      async readTerminalFacts(address: string) {
        const reply = await coreRpc(coreSocket, "terminal.get", { terminal: address });
        return coreTerminalFactsSchema.parse(reply.result);
      },
      async readTerminalScreen(address: string, lines = 50) {
        const reply = await coreRpc(coreSocket, "terminal.read", { terminal: address, lines });
        return coreScreenSchema.parse(reply.result).text;
      },
      async listCoreTerminals() {
        const reply = await coreRpc(coreSocket, "terminal.list", { all: true });
        return coreListSchema.parse(reply.result).terminals;
      },
    });
  } finally {
    await contextB.close();
    await linked?.dispose();
    try {
      await core?.stop();
    } finally {
      try {
        files?.cleanup();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
}

test.describe("Scratch multi-device sharing and control return (SIGO-609)", () => {
  test("two devices share the same Scratch terminal, see each other's output, and show takeover notices on summon", async ({
    browser,
    page,
  }) => {
    await withMultiDeviceScratch(
      browser,
      page,
      async ({ deviceA, deviceB, readTerminalFacts, readTerminalScreen }) => {
        // 1. Device A focuses the layout pane and summons Scratch.
        await deviceA.focusMainPane();
        await deviceA.pressToggleScratch();
        await expect(deviceA.scratchSheet).toBeVisible();
        await expect(deviceA.scratchInput).toBeFocused();
        await expect(deviceA.scratchSheet.getByText("Observing")).toHaveCount(0);

        const addrA = await deviceA.scratchSheet.getAttribute("data-scratch-address");
        expect(addrA).toBeTruthy();
        if (!addrA) throw new Error("Missing scratch terminal address on Device A");

        const readCols = async () => {
          const facts = await readTerminalFacts(addrA);
          return facts.size?.cols ?? facts.cols ?? 0;
        };
        await expect.poll(readCols, { timeout: 10_000 }).toBeGreaterThan(100);
        const colsA = await readCols();

        // Split the token with empty quotes so the assertion matches real shell stdout, not command echo.
        await deviceA.page.keyboard.type('echo SIGO_SHARED""_A_609');
        await deviceA.page.keyboard.press("Enter");
        await expect
          .poll(() => readTerminalScreen(addrA), { timeout: 10_000 })
          .toContain("SIGO_SHARED_A_609");
        await expect
          .poll(() => deviceA.screen(terminalCanvas(deviceA.scratchSheet)), { timeout: 10_000 })
          .toContain("SIGO_SHARED_A_609");

        // 2. Device B summons Scratch in the same Files root: gets the exact same terminal,
        // sees Device A's output, and takes control immediately (resizing Scratch PTY to Device B's narrower sheet)
        // while Device A sees "<Device> just typed".
        await deviceB.focusMainPane();
        await deviceB.pressToggleScratch();
        await expect(deviceB.scratchSheet).toBeVisible();
        await expect(deviceB.scratchSheet).toHaveAttribute("data-scratch-address", addrA);
        await expect(deviceB.scratchInput).toBeFocused();
        await expect(deviceB.scratchSheet.getByText("Observing")).toHaveCount(0);
        await expect(deviceB.scratchSheet.locator('[data-slot="pane-other-input"]')).toHaveCount(0);

        await expect.poll(readCols, { timeout: 10_000 }).toBeLessThan(colsA);

        await expect
          .poll(() => deviceB.screen(terminalCanvas(deviceB.scratchSheet)), { timeout: 10_000 })
          .toContain("SIGO_SHARED_A_609");

        // Device A (which previously held control of Scratch) sees "<Device> just typed" and the takeover banner.
        await expect(deviceA.scratchSheet.locator('[data-slot="pane-other-input"]')).toContainText(
          "just typed",
          { timeout: 10_000 },
        );
        await expect(deviceA.scratchSheet.locator('[data-slot="pane-takeover"]')).toContainText(
          "just typed in this terminal",
          { timeout: 10_000 },
        );

        // Device B types directly; output appears in core and on Device A's Scratch canvas.
        await deviceB.page.keyboard.type('echo SIGO_SHARED""_B_609');
        await deviceB.page.keyboard.press("Enter");
        await expect
          .poll(() => readTerminalScreen(addrA), { timeout: 10_000 })
          .toContain("SIGO_SHARED_B_609");
        await expect
          .poll(() => deviceA.screen(terminalCanvas(deviceA.scratchSheet)), { timeout: 10_000 })
          .toContain("SIGO_SHARED_B_609");

        // 3. Device A types back in Scratch: reclaims control, restores Device A's PTY width, clears its notice,
        // and Device B sees "This computer just typed".
        await deviceA.scratchSheet.getByRole("region", { name: "Terminal screen" }).click();
        await expect(deviceA.scratchInput).toBeFocused();
        await deviceA.page.keyboard.type('echo SIGO_SHARED""_A2_609');
        await deviceA.page.keyboard.press("Enter");

        await expect.poll(readCols, { timeout: 10_000 }).toBe(colsA);
        await expect(deviceA.scratchSheet.locator('[data-slot="pane-other-input"]')).toHaveCount(0);
        await expect(deviceA.scratchSheet.locator('[data-slot="pane-takeover"]')).toHaveCount(0);
        await expect(deviceB.scratchSheet.locator('[data-slot="pane-other-input"]')).toHaveText(
          "This computer just typed",
          { timeout: 10_000 },
        );
        await expect(deviceB.scratchSheet.locator('[data-slot="pane-takeover"]')).toContainText(
          "This computer just typed in this terminal",
          { timeout: 10_000 },
        );
        await expect
          .poll(() => deviceB.screen(terminalCanvas(deviceB.scratchSheet)), { timeout: 10_000 })
          .toContain("SIGO_SHARED_A2_609");
      },
    );
  });

  test("concurrent first summon from two devices creates only one Scratch terminal", async ({
    browser,
    page,
  }) => {
    await withMultiDeviceScratch(
      browser,
      page,
      async ({ files, deviceA, deviceB, listCoreTerminals }) => {
        const before = (await listCoreTerminals()).filter(
          (terminal) => terminal.labels?.[SCRATCH_TERMINAL_LABEL] !== undefined,
        );
        expect(before).toHaveLength(0);

        await Promise.all([deviceA.focusMainPane(), deviceB.focusMainPane()]);

        // Trigger both first summons simultaneously from two distinct browser contexts.
        await Promise.all([deviceA.pressToggleScratch(), deviceB.pressToggleScratch()]);

        await Promise.all([
          expect(deviceA.scratchSheet).toBeVisible({ timeout: 15_000 }),
          expect(deviceB.scratchSheet).toBeVisible({ timeout: 15_000 }),
        ]);

        await expect
          .poll(() => deviceA.scratchSheet.getAttribute("data-scratch-address"), {
            timeout: 15_000,
          })
          .toBeTruthy();
        await expect
          .poll(() => deviceB.scratchSheet.getAttribute("data-scratch-address"), {
            timeout: 15_000,
          })
          .toBeTruthy();

        const addrA = await deviceA.scratchSheet.getAttribute("data-scratch-address");
        const addrB = await deviceB.scratchSheet.getAttribute("data-scratch-address");
        expect(addrA).toBeTruthy();
        expect(addrB).toBe(addrA);

        const scratches = (await listCoreTerminals()).filter(
          (terminal) => terminal.labels?.[SCRATCH_TERMINAL_LABEL] !== undefined,
        );
        expect(scratches).toHaveLength(1);
        expect(scratches[0]?.address).toBe(addrA);
        expect(scratches[0]?.labels?.[SCRATCH_TERMINAL_LABEL]).toBe(files.repoDir);
      },
    );
  });

  test("hiding Scratch returns control when prior pane was untouched, and stays Observing without resizing when another device typed", async ({
    browser,
    page,
  }) => {
    await withMultiDeviceScratch(browser, page, async ({ deviceA, deviceB, probe }) => {
      // Establish Device A as the control holder of main-pane at Device A's wide viewport grid.
      await deviceA.focusMainPane();
      await deviceA.page.keyboard.type("A");
      await expect.poll(async () => (await probe()).keys, { timeout: 15_000 }).toBe("41");
      await expect(deviceA.mainPane.locator('[data-slot="pane-other-input"]')).toHaveCount(0);

      const gridA = (await probe()).grid;
      const winchesA = (await probe()).winches ?? 0;

      // 1. No other device typed while Scratch was open: hiding Scratch returns focus and control immediately.
      await deviceA.pressToggleScratch();
      await expect(deviceA.scratchSheet).toBeVisible();
      await expect(deviceA.scratchInput).toBeFocused();

      await deviceA.pressToggleScratch();
      await expect(deviceA.scratchSheet).toBeHidden();
      await expect(deviceA.mainInput).toBeFocused();

      await deviceA.page.keyboard.type("X");
      await expect.poll(async () => (await probe()).keys, { timeout: 15_000 }).toBe("4158");
      const afterUntouched = await probe();
      expect(afterUntouched.grid).toEqual(gridA);
      expect(afterUntouched.winches ?? 0).toBe(winchesA);
      await expect(deviceA.mainPane.locator('[data-slot="pane-other-input"]')).toHaveCount(0);

      // 2. Open Scratch on Device A, then have Device B type into Device A's previously focused pane.
      await deviceA.pressToggleScratch();
      await expect(deviceA.scratchSheet).toBeVisible();
      await expect(deviceA.scratchInput).toBeFocused();

      await deviceB.focusMainPane();
      await deviceB.page.keyboard.type("B");
      await expect.poll(async () => (await probe()).keys, { timeout: 15_000 }).toBe("415842");

      // Device B's narrower viewport resized the PTY and displaced Device A into Observing.
      await expect.poll(async () => (await probe()).grid, { timeout: 10_000 }).not.toEqual(gridA);
      const afterB = await probe();
      const gridB = afterB.grid;
      const winchesAfterB = afterB.winches ?? 0;

      await expect(deviceA.mainPane.locator('[data-slot="pane-other-input"]')).toContainText(
        "just typed",
        { timeout: 10_000 },
      );

      // 3. Hide Scratch on Device A: DOM focus returns to main-pane WITHOUT stealing control back.
      await deviceA.pressToggleScratch();
      await expect(deviceA.scratchSheet).toBeHidden();
      await expect(deviceA.mainInput).toBeFocused();

      // Main pane stays Observing with "<Device> just typed" and untouched PTY dimensions.
      await expect(deviceA.mainPane.locator('[data-slot="pane-other-input"]')).toContainText(
        "just typed",
      );
      expect((await probe()).grid).toEqual(gridB);
      expect((await probe()).winches ?? 0).toBe(winchesAfterB);

      // Causal barrier: Device B sends another byte on its existing control epoch. If hiding Scratch
      // had stolen control back, Device B's byte would trigger a retake + SIGWINCH or be dropped.
      await deviceB.page.keyboard.type("C");
      await expect.poll(async () => (await probe()).keys, { timeout: 15_000 }).toBe("41584243");
      const afterBarrier = await probe();
      expect(afterBarrier.grid).toEqual(gridB);
      expect(afterBarrier.winches ?? 0).toBe(winchesAfterB);
      await expect(deviceA.mainPane.locator('[data-slot="pane-other-input"]')).toContainText(
        "just typed",
      );

      // 4. Typing on Device A now implicitly takes control back and restores Device A's PTY grid.
      await deviceA.page.keyboard.type("D");
      await expect.poll(async () => (await probe()).keys, { timeout: 15_000 }).toBe("4158424344");
      await expect.poll(async () => (await probe()).grid, { timeout: 10_000 }).toEqual(gridA);
      await expect(deviceA.mainPane.locator('[data-slot="pane-other-input"]')).toHaveCount(0);
    });
  });
});
