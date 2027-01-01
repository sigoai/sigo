import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { waitForStablePaneGrids } from "./desktop-native-grid-fixture.ts";

// Native NSH Desktop Scratch sheet acceptance (`Decision 0113`, `SIGO-1190`):
// geometry/clamp/persistence, zoom routing by Scratch focus, View menu title/enabled state,
// background pane/PTY invariance, and reduced-motion toggle seam. Real display-recording motion
// and physical Cmd+Shift+Enter timing remain in the manual acceptance plan.

const hc = process.env.SIGO_TEST_HC;

const shortcutMenuSchema = z.object({
  menuItems: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      displayLabel: z.string(),
      enabled: z.boolean(),
      statusDot: z.boolean().optional(),
      generation: z.number(),
    }),
  ),
});

test.describe("native NSH desktop Scratch sheet @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087).",
  );

  test("SIGO-1190: geometry, clamped/persisted resize, zoom routing, and background PTY invariance", async () => {
    test.skip(!hc, "Requires an isolated real herdr-core (SIGO_TEST_HC).");
    test.setTimeout(120_000);

    const temp = mkdtempSync("/tmp/sigo-nsh-scratch1190-");
    const coreRoot = join(temp, "core");
    const socket = join(coreRoot, "herdr-core", "default.sock");
    const desktopRoot = join(temp, "desktop");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let app: NativeDesktopSession | undefined;
    try {
      core = await startCore(coreRoot, "scratch-sheet", socket, { probeCwd: temp });
      await seedSinglePaneSpace(socket);

      app = await launchNativeDesktop(desktopRoot, {
        coreSocket: socket,
        daemon: true,
        env: { SIGO_DISABLE_AUTO_UPDATE: "1" },
      });

      await expect
        .poll(async () => (await app!.client.layoutSnapshot()).focusedPaneId, { timeout: 25_000 })
        .toBe("probe-pane");
      await app.client.dispatchIntent({ type: "takeControl", paneId: "probe-pane" });
      const [before] = await waitForStablePaneGrids(app.client, [
        { paneId: "probe-pane", probe: core.probe },
      ]);
      if (!before) throw new Error("The pane has no settled size.");

      const opened = await app.client.scratchOpen();
      expect(opened.open).toBe(true);
      expect(opened.phase).toBe("ready");
      expect(opened.observing).toBe(false);
      expect(opened.focusTarget).toBe("scratch-input");
      expect(opened.heading).toMatch(/^Scratch · .+/u);
      expect(opened.name.length).toBeGreaterThan(0);
      expect(opened.root.length).toBeGreaterThan(0);
      expect(opened.stageHeightPx).toBeGreaterThan(400);
      expect(
        Math.abs(opened.heightPx - Math.round(opened.stageHeightPx * 0.4)),
      ).toBeLessThanOrEqual(1);

      // Drag height clamps to [min(120, gridH), floor(gridH * 0.85)] and persists per device.
      const committed = await app.client.scratchSetSheetHeight(500);
      expect(committed.heightPx).toBe(500);
      const clampedLow = await app.client.scratchSetSheetHeight(10);
      expect(clampedLow.heightPx).toBe(120);
      const maxAllowed = Math.floor(clampedLow.stageHeightPx * 0.85);
      const clampedHigh = await app.client.scratchSetSheetHeight(99999);
      expect(clampedHigh.heightPx).toBe(maxAllowed);
      const remembered = await app.client.scratchSetSheetHeight(480);
      expect(remembered.heightPx).toBe(480);
      const prefPath = join(desktopRoot, "data", "scratch-sheet.json");
      expect(existsSync(prefPath)).toBe(true);
      expect(readFileSync(prefPath, "utf8")).toContain('"heightPx":480');

      // Zoom shortcut/menu routes to Scratch only while Scratch owns focus (layout zoom untouched).
      await app.client.scratchSetFocus("scratch-header");
      const menuZoom = z
        .object({ executed: z.boolean() })
        .parse(await app.client.call("shortcuts.invokeMenuItem", { id: "toggle-pane-zoom" }));
      expect(menuZoom.executed).toBe(true);
      const zoomed = await app.client.scratchSnapshot();
      expect(zoomed.zoomed).toBe(true);
      expect((await app.client.layoutSnapshot()).zoomedPaneId).toBe("");
      await app.client.scratchSetFocus("scratch-input");
      const zoomedAgain = await app.client.call("shortcuts.dispatchKey", {
        phase: "keyDown",
        key: "Enter",
        code: "Enter",
        meta: true,
        shift: true,
        focus: "terminal",
      });
      expect(z.object({ action: z.string(), consumed: z.boolean() }).parse(zoomedAgain)).toEqual({
        action: "toggle-pane-zoom",
        consumed: true,
      });
      expect((await app.client.scratchSnapshot()).zoomed).toBe(false);
      expect((await app.client.layoutSnapshot()).zoomedPaneId).toBe("");

      // Main layout pane PTY size, winches, pid, and bytes stay untouched throughout.
      const whileScratch = await core.probe();
      expect(whileScratch.grid).toEqual(before.grid);
      expect(whileScratch.winches ?? 0).toBe(before.winches ?? 0);
      expect(whileScratch.pid).toBe(before.pid);
      expect(whileScratch.keys).toBe(before.keys);

      // Native View menu Scratch item reflects open/hidden state and stays invokable.
      const openMenu = shortcutMenuSchema.parse(await app.client.call("shortcuts.snapshot"));
      const openItem = openMenu.menuItems.find((item) => item.id === "toggle-scratch");
      expect(openItem?.title).toBe("Hide Scratch");
      expect(openItem?.displayLabel).toBe("Hide Scratch  ⌘J");
      expect(openItem?.enabled).toBe(true);

      await app.client.scratchClose();
      const closed = await app.client.scratchSnapshot();
      expect(closed.open).toBe(false);
      expect(closed.focusTarget).toBe("main-pane");
      const closedMenu = shortcutMenuSchema.parse(await app.client.call("shortcuts.snapshot"));
      const closedItem = closedMenu.menuItems.find((item) => item.id === "toggle-scratch");
      expect(closedItem?.title).toBe("Toggle Scratch");
      expect(closedItem?.enabled).toBe(true);
      const reopened = await app.client.call("shortcuts.invokeMenuItem", {
        id: "toggle-scratch",
      });
      expect(z.object({ executed: z.boolean() }).parse(reopened).executed).toBe(true);
      await expect
        .poll(async () => (await app!.client.scratchSnapshot()).open, { timeout: 15_000 })
        .toBe(true);

      // Reduced-motion seam toggles both ways (native motion recording is separate acceptance).
      const reduced = z
        .object({ reducedMotion: z.boolean() })
        .parse(await app.client.call("test.motion.setReduced", { enabled: false }));
      expect(reduced.reducedMotion).toBe(false);
      const restored = z
        .object({ reducedMotion: z.boolean() })
        .parse(await app.client.call("test.motion.setReduced", { enabled: true }));
      expect(restored.reducedMotion).toBe(true);

      await app.client.scratchClose();
      const after = await core.probe();
      expect(after.grid).toEqual(before.grid);
      expect(after.winches ?? 0).toBe(before.winches ?? 0);
      expect(after.pid).toBe(before.pid);
    } finally {
      await cleanUp(
        () => app?.close(),
        () => core?.stop(),
        () => rmSync(temp, { recursive: true, force: true }),
      );
    }
  });

  test("Scratch keeps keyboard focus across layout changes and hands IME input to the clicked pane", async () => {
    test.skip(!hc, "Requires an isolated real herdr-core (SIGO_TEST_HC).");
    test.setTimeout(90_000);
    const temp = mkdtempSync("/tmp/sigo-scratch-ime-");
    const root = join(temp, "core");
    const socket = join(root, "herdr-core", "default.sock");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let app: NativeDesktopSession | undefined;
    try {
      core = await startCore(root, "scratch-ime", socket, { probeCwd: temp });
      await seedSinglePaneSpace(socket);
      app = await launchNativeDesktop(join(temp, "desktop"), { coreSocket: socket, daemon: true });
      const client = app.client;
      const main = "probe-pane";
      await expect.poll(async () => (await client.layoutSnapshot()).focusedPaneId).toBe(main);
      await client.dispatchIntent({ type: "takeControl", paneId: main });
      await waitForStablePaneGrids(client, [{ paneId: main, probe: core.probe }]);
      const { paneId: scratch } = await client.scratchOpen();
      const expectFocus = async (paneId: string, target: string) => {
        await expect(async () => {
          expect((await client.scratchSnapshot()).focusTarget).toBe(target);
          expect((await client.paneMetrics(paneId)).focused).toBe(true);
          expect((await client.paneMetrics(paneId === main ? scratch : main)).focused).toBe(false);
          expect((await client.paneIme(paneId, { action: "state" })).firstResponder).toBe(true);
        }).toPass({ timeout: 10_000 });
      };
      await expectFocus(scratch, "scratch-input");
      const { mountCount } = await client.paneMetrics(scratch);
      const mark = { action: "setMarkedText", text: "ni", selection_location: 2 } as const;
      await client.paneIme(scratch, mark);
      await client.layoutDispatchIntent({ type: "renamePane", paneId: main, name: "Background" });
      expect((await client.paneMetrics(scratch)).focused).toBe(true);
      expect((await client.paneIme(scratch, { action: "state" })).preeditText).toBe("ni");
      await client.paneIme(scratch, { action: "cancelPreeditKey" });
      const click = (paneId: string) =>
        client.call("test.window.clickTerminal", { paneId, col: 3, row: 1 });
      await click(main);
      await expectFocus(main, "main-pane");
      const before = (await client.paneMetrics(scratch)).inputBytes;
      const marked = await client.paneIme(main, mark);
      expect(marked.preeditText).toBe("ni");
      expect((await client.paneIme(scratch, { action: "state" })).preeditText).toBe("");
      await client.paneIme(main, { action: "insertText", text: "你" });
      await expect
        .poll(async () => (await core!.probe()).keys)
        .toBe(Buffer.from("你").toString("hex"));
      expect((await client.paneMetrics(scratch)).inputBytes).toBe(before);
      await click(scratch);
      await expectFocus(scratch, "scratch-input");
      expect((await client.paneMetrics(scratch)).mountCount).toBe(mountCount);
      const active = await client.paneIme(scratch, mark);
      expect(active.firstRectScreen.y).toBeLessThan(marked.firstRectScreen.y);
      await client.paneIme(scratch, { action: "insertText", text: "好" });
      await expect
        .poll(async () => (await client.paneMetrics(scratch)).inputBytes)
        .toBe(before + 3);
      expect((await core.probe()).keys).toBe(Buffer.from("你").toString("hex"));
    } finally {
      await cleanUp(
        () => app?.close(),
        () => core?.stop(),
        () => rmSync(temp, { recursive: true, force: true }),
      );
    }
  });

  test("Scratch keeps its own text while a split pane is selected behind it", async () => {
    test.skip(!hc, "Requires an isolated real herdr-core (SIGO_TEST_HC).");
    test.setTimeout(90_000);
    const temp = mkdtempSync("/tmp/sigo-scratch-split-");
    const root = join(temp, "core");
    const socket = join(root, "herdr-core", "default.sock");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let app: NativeDesktopSession | undefined;
    try {
      core = await startCore(root, "scratch-split", socket, { probeCwd: temp });
      await seedSinglePaneSpace(socket);
      app = await launchNativeDesktop(join(temp, "desktop"), { coreSocket: socket, daemon: true });
      const client = app.client;
      await expect
        .poll(async () => (await client.layoutSnapshot()).focusedPaneId, { timeout: 25_000 })
        .toBe("probe-pane");
      const text = async (paneId: string) => (await client.paneGridText(paneId)).text;
      const type = async (paneId: string, committed: string) => {
        await expect(async () => {
          expect((await client.paneIme(paneId, { action: "state" })).firstResponder).toBe(true);
        }).toPass({ timeout: 15_000 });
        await client.paneIme(paneId, {
          action: "setMarkedText",
          text: "ni",
          selection_location: 2,
        });
        await client.paneIme(paneId, { action: "insertText", text: committed });
      };

      // The split keeps its input record after its terminal is ready.
      const layout = await client.layoutDispatchIntent({
        type: "createSplit",
        paneId: "probe-pane",
        direction: "right",
      });
      const split = layout.focusedPaneId;
      expect(split).not.toBe("probe-pane");
      await type(split, "分");
      await expect.poll(() => text(split)).toContain("分");

      const { paneId: scratch } = await client.scratchOpen();
      await type(scratch, "临");
      await expect.poll(() => text(scratch)).toContain("临");
      expect(await text(split)).not.toContain("临");
      expect((await client.layoutSnapshot()).focusedPaneId).toBe(split);
    } finally {
      await cleanUp(
        () => app?.close(),
        () => core?.stop(),
        () => rmSync(temp, { recursive: true, force: true }),
      );
    }
  });

  test("SIGO-1190: remembered sheet height reloads after app restart", async () => {
    test.skip(!hc, "Requires an isolated real herdr-core (SIGO_TEST_HC).");
    test.setTimeout(150_000);

    const temp = mkdtempSync("/tmp/sigo-nsh-scratch1190-restart-");
    const coreRoot = join(temp, "core");
    const socket = join(coreRoot, "herdr-core", "default.sock");
    const desktopRoot = join(temp, "desktop");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let app: NativeDesktopSession | undefined;
    try {
      core = await startCore(coreRoot, "scratch-sheet-restart", socket, { probeCwd: temp });
      await seedSinglePaneSpace(socket);

      app = await launchNativeDesktop(desktopRoot, {
        coreSocket: socket,
        daemon: true,
        env: { SIGO_DISABLE_AUTO_UPDATE: "1" },
      });
      await expect
        .poll(async () => (await app!.client.layoutSnapshot()).focusedPaneId, { timeout: 25_000 })
        .toBe("probe-pane");
      await app.client.scratchOpen();
      expect((await app.client.scratchSetSheetHeight(480)).heightPx).toBe(480);
      await app.close();
      app = undefined;

      app = await launchNativeDesktop(desktopRoot, {
        coreSocket: socket,
        daemon: true,
        env: { SIGO_DISABLE_AUTO_UPDATE: "1" },
      });
      await expect
        .poll(async () => (await app!.client.layoutSnapshot()).focusedPaneId, { timeout: 25_000 })
        .toBe("probe-pane");
      await app.client.scratchOpen();
      const restored = await app.client.scratchSnapshot();
      expect(restored.open).toBe(true);
      expect(restored.heightPx).toBe(480);
    } finally {
      await cleanUp(
        () => app?.close(),
        () => core?.stop(),
        () => rmSync(temp, { recursive: true, force: true }),
      );
    }
  });
});
