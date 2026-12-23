import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Keyboard Resize mode (SIGO-1204, design decision 0180). Clicks and keys are real NSEvents sent
// through NSApplication, so they pass the event monitor that keeps the mode's keys from the PTY.

const LEFT = "p-left";
const TOP = "p-top";

const KEY = {
  left: { text: "a", keyCode: 123 },
  right: { text: "a", keyCode: 124 },
  down: { text: "a", keyCode: 125 },
  up: { text: "a", keyCode: 126 },
  enter: { text: "\r", keyCode: 36 },
  escape: { text: "\u001b", keyCode: 53 },
  letter: { text: "z", keyCode: 6 },
  palette: { text: "k", keyCode: 40, command: true },
} as const;

/** macOS key codes of the letters this spec types. */
const LETTERS: Readonly<Record<string, number>> = {
  a: 0,
  e: 14,
  i: 34,
  n: 45,
  p: 35,
  r: 15,
  s: 1,
  z: 6,
  " ": 49,
};

function letters(word: string) {
  return Array.from(word, (text) => ({ text, keyCode: LETTERS[text]! }));
}

const clickedSchema = z.object({ clicked: z.boolean() });
const paletteSchema = z.object({ paletteOpen: z.boolean(), paletteQuery: z.string() });

function block(id: string, terminal: string) {
  return { id, type: "block", content: { terminal } };
}

test.describe("native Desktop keyboard Resize mode @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Requires Apple Silicon macOS.",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;

  test.afterEach(async () => {
    await session?.close();
    session = undefined;
    await core?.stop();
    core = undefined;
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  /** One split in the app: the left pane beside two panes above each other. */
  async function start() {
    const sigoBin = compiledSigo();
    test.setTimeout(150_000);

    root = mkdtempSync("/tmp/sigo-resize-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "resize", coreSocket, {
      extraTerminals: ["top", "bottom"],
    });
    const { probe } = core;
    const [top, bottom] = core.extraAddresses;
    if (!top || !bottom) throw new Error("Missing extra terminals");
    const layout = (name: string) => ({
      spaces: [
        {
          id: "sp-resize",
          name,
          folder: root,
          tabs: [
            {
              id: "tb-resize",
              root: {
                id: "row",
                type: "row",
                children: [
                  block(LEFT, "t7"),
                  {
                    id: "column",
                    type: "column",
                    children: [block(TOP, top), block("p-bottom", bottom)],
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    await layoutRpc(coreSocket, "doc.set", { version: 0, value: layout("Resize") });

    const launch = () =>
      launchNativeDesktop(root!, {
        coreSocket,
        env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
      });
    session = await launch();
    const client = () => {
      if (!session) throw new Error("the app is not running");
      return session.client;
    };

    const snapshot = () => client().layoutSnapshot();
    const resizing = async () => (await snapshot()).paneResize?.paneId;
    const press = async (key: (typeof KEY)[keyof typeof KEY], pane = LEFT) => {
      await expect
        .poll(() =>
          client().call("test.window.keyDown", {
            windowPaneId: pane,
            expectedPaneId: pane,
            throughApplication: true,
            ...key,
          }),
        )
        .toEqual({ firstResponderPaneId: pane });
    };
    const click = async (testId: string) => {
      await expect
        .poll(
          async () =>
            clickedSchema.parse(
              await client().call("test.window.clickElement", { testId, throughApplication: true }),
            ).clicked,
        )
        .toBe(true);
    };
    /** Share of the left column in whole percent, from the split the workbench draws. */
    const share = async (splitId = "row", first = "p-left") => {
      const { stageDividers, stagePanes } = await snapshot();
      const divider = stageDividers?.find((entry) => entry.splitId === splitId);
      const pane = stagePanes?.find((entry) => entry.paneId === first);
      if (!divider || !pane) return -1;
      const size = divider.axis === "row" ? pane.width : pane.height;
      return Math.round((size / divider.containerExtent) * 100);
    };
    const ready = async () => {
      await expect.poll(async () => (await snapshot()).connected, { timeout: 20_000 }).toBe(true);
      await expect
        .poll(async () => (await client().paneGridText(LEFT)).text, { timeout: 20_000 })
        .toContain("KEYS[");
      await client().layoutDispatchIntent({ type: "focusPane", paneId: LEFT });
      await client().call("test.window.clickTerminal", { paneId: LEFT });
      await expect
        .poll(async () => (await client().paneMetrics(LEFT)).controlState)
        .toBe("Controlled");
    };
    /** Clicks the pane's name and chooses More > Resize pane in the native menu. */
    const openFromMenu = async () => {
      // The click returns once the menu closed.
      const opening = client().call("test.window.clickElement", {
        testId: `pane-title-button-${LEFT}`,
        throughApplication: true,
      });
      await expect
        .poll(() =>
          client()
            .call("test.window.chooseMenuItem", { path: ["More", "Resize pane"] })
            .catch((error: unknown) => String(error)),
        )
        .toEqual({ chosen: true });
      await opening;
      await expect.poll(resizing).toBe(LEFT);
    };

    const restart = async () => {
      await session?.close();
      session = await launch();
      await ready();
    };
    await ready();
    expect(await share()).toBe(50);
    return {
      click,
      client,
      coreSocket,
      layout,
      openFromMenu,
      press,
      probe,
      resizing,
      restart,
      share,
      snapshot,
    };
  }

  test("resizes with real clicks and keys, keeps them from the PTY, and never overwrites another device", async () => {
    test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core.");
    const {
      click,
      client,
      coreSocket,
      layout,
      openFromMenu,
      press,
      probe,
      resizing,
      restart,
      share,
      snapshot,
    } = await start();
    const writes = (await snapshot()).editWriteCount;

    // Right three times is a live preview; Enter saves it once.
    await openFromMenu();
    for (const expected of [55, 60, 65]) {
      await press(KEY.right);
      await expect.poll(() => share()).toBe(expected);
    }
    // Other keys do nothing and are not typed.
    await press(KEY.letter);
    expect((await snapshot()).editWriteCount).toBe(writes);
    await press(KEY.enter);
    await expect.poll(resizing).toBe("");
    await expect.poll(async () => (await snapshot()).editWriteCount).toBe(writes + 1);
    expect(await share()).toBe(65);

    // Escape puts the divider back.
    await openFromMenu();
    await press(KEY.left);
    await expect.poll(() => share()).toBe(60);
    await press(KEY.escape);
    await expect.poll(resizing).toBe("");
    await expect.poll(() => share()).toBe(65);
    expect((await snapshot()).editWriteCount).toBe(writes + 1);

    // None of those keys reached the program, and the pane has the keyboard again.
    expect((await probe()).keys).toBe("");
    await press(KEY.letter);
    await expect.poll(async () => (await probe()).keys).toBe("7a");

    // The palette opens the same mode, on the pane that was focused.
    await client().layoutDispatchIntent({ type: "focusPane", paneId: TOP });
    await client().call("test.window.clickTerminal", { paneId: TOP });
    await press(KEY.palette, TOP);
    await expect
      .poll(async () => paletteSchema.parse(await client().call("shortcuts.snapshot")).paletteOpen)
      .toBe(true);
    // The search field has the keyboard now, not a pane.
    const type = (key: { text: string; keyCode: number }) =>
      client().call("test.window.keyDown", {
        windowPaneId: TOP,
        expectedPaneId: "",
        throughApplication: true,
        ...key,
      });
    for (const key of letters("resize pane")) {
      expect(await type(key)).toEqual({ firstResponderPaneId: "" });
    }
    await expect
      .poll(async () => paletteSchema.parse(await client().call("shortcuts.snapshot")).paletteQuery)
      .toBe("resize pane");
    await type(KEY.enter);
    await expect.poll(resizing).toBe(TOP);

    // In a nested split each axis has its own divider.
    await press(KEY.down, TOP);
    await expect.poll(() => share("column", TOP)).toBe(55);
    expect(await share()).toBe(65);
    await press(KEY.left, TOP);
    await expect.poll(() => share()).toBe(60);
    expect(await share("column", TOP)).toBe(55);

    // A click elsewhere keeps the sizes on screen.
    await click(`pane-title-button-${LEFT}`);
    await expect.poll(resizing).toBe("");
    await expect.poll(async () => (await snapshot()).editWriteCount).toBe(writes + 3);
    expect([await share(), await share("column", TOP)]).toEqual([60, 55]);

    // Another device changes the layout: the mode ends, says so, and saves nothing.
    await expect.poll(async () => (await snapshot()).focusedPaneId).toBe(LEFT);
    await openFromMenu();
    await press(KEY.right);
    await expect.poll(() => share()).toBe(65);
    const { version } = await snapshot();
    await layoutRpc(coreSocket, "doc.set", { version, value: layout("Renamed") });
    await expect.poll(resizing).toBe("");
    await expect.poll(async () => (await snapshot()).paneResize?.stoppedId).toBe(1);
    await expect.poll(() => share()).toBe(50);
    expect((await snapshot()).editWriteCount).toBe(writes + 3);
    // The notice starts the mode again.
    await click("toast-action-resize-stopped");
    await expect.poll(resizing).toBe(LEFT);

    // A saved size survives a restart of the app.
    await press(KEY.right);
    await press(KEY.enter);
    await expect.poll(async () => (await snapshot()).editWriteCount).toBe(writes + 4);
    await restart();
    expect(await share()).toBe(55);
  });

  test("a click on Cancel puts the divider back, and a click on Save keeps it", async () => {
    test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core.");
    const { click, openFromMenu, press, probe, resizing, share, snapshot } = await start();
    const writes = (await snapshot()).editWriteCount;

    await openFromMenu();
    await press(KEY.right);
    await expect.poll(() => share()).toBe(55);
    await click(`pane-resize-cancel-${LEFT}`);
    await expect.poll(resizing).toBe("");
    await expect.poll(() => share()).toBe(50);
    expect((await snapshot()).editWriteCount).toBe(writes);

    await openFromMenu();
    await press(KEY.left);
    await press(KEY.left);
    await expect.poll(() => share()).toBe(40);
    await click(`pane-resize-save-${LEFT}`);
    await expect.poll(resizing).toBe("");
    await expect.poll(async () => (await snapshot()).editWriteCount).toBe(writes + 1);
    expect(await share()).toBe(40);

    // The buttons hand the keyboard back to the terminal.
    await press(KEY.letter);
    await expect.poll(async () => (await probe()).keys).toBe("7a");
  });
});
