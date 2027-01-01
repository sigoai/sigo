import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { expectViewVisible } from "./desktop-native-ui.ts";

// The Pane overview (design decision 0266) over live terminals. The events are real NSEvents sent
// through NSApplication, so they pass the monitor that watches Command. The window is said to be in
// front, because test apps stay behind; an input method of the system is not covered.

const OTHERS = 19;

test.describe("native Desktop Pane overview @desktop-native", () => {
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

  test("two presses of Command and a letter reach any of 20 panes, and the terminals notice nothing", async () => {
    test.setTimeout(150_000);
    root = mkdtempSync("/tmp/sigo-overview-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "overview", coreSocket, {
      extraTerminals: Array.from({ length: OTHERS }, (_, index) => `other-${index + 1}`),
    });
    const pane = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });
    const others = core.extraAddresses.map((address, index) => pane(`p${index + 2}`, address));
    expect(others).toHaveLength(OTHERS);
    const tab = (id: string, children: readonly object[]) => ({
      id,
      root: { id: `row-${id}`, type: "row", children },
    });
    await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp",
            name: "Many",
            folder: root,
            tabs: [
              tab("one", [pane("p1", "t7"), ...others.slice(0, 1)]),
              ...Array.from({ length: 9 }, (_, index) =>
                tab(`more-${index}`, others.slice(1 + index * 2, 3 + index * 2)),
              ),
            ],
          },
        ],
      },
    });
    session = await launchNativeDesktop(root, { coreSocket, daemon: true });
    const { client } = session;
    await client.call("window.setForeground", { foreground: true });
    await expect
      .poll(async () => (await client.paneGridText("p1")).text, { timeout: 20_000 })
      .toContain("KEYS[]");
    const { probe } = core;
    // Nobody worked in the terminal here yet, so it has the size it started with.
    const started = (await probe()).grid;

    const command = async (down: boolean) => {
      const sent = await client.call("test.window.modifiers", {
        testId: "tab-strip",
        ...(down && { command: true }),
      });
      expect(sent).toEqual({ sent: true });
    };
    const twice = async () => {
      for (const down of [true, false, true, false]) await command(down);
    };
    const press = (testId: string, text: string, keyCode: number, modifiers = {}) =>
      client.call("test.window.pressKey", { testId, text, keyCode, ...modifiers });
    const shown = async () => {
      const { ids } = (await client.call("test.ui.visibleIds")) as { ids: string[] };
      return ids.includes("pane-overview");
    };
    const picture = async (name: string) => {
      const shot = await client.windowScreenshot({ scale: 2 });
      if (shot.pngBase64) {
        await test.info().attach(name, {
          body: Buffer.from(shot.pngBase64, "base64"),
          contentType: "image/png",
        });
      }
      return shot.method;
    };

    await picture("workbench");
    // Copy and paste are two presses of Command with a key in between.
    await command(true);
    await press("tab-strip", "c", 8, { command: true });
    await command(false);
    await command(true);
    await command(false);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await shown()).toBe(false);

    await twice();
    await expectViewVisible(client, "pane-overview");
    await new Promise((resolve) => setTimeout(resolve, 700));
    await picture("overview");
    expect((await probe()).grid).toEqual(started);

    // The third pane has the third letter, and is in another tab.
    await press("overview-keys", "d", 2);
    await expect.poll(shown).toBe(false);
    await expect.poll(async () => (await client.layoutSnapshot()).focusedPaneId).toBe("p3");

    // Return goes back to the pane before.
    await twice();
    await expectViewVisible(client, "pane-overview");
    await press("overview-keys", "\r", 36);
    await expect.poll(async () => (await client.layoutSnapshot()).focusedPaneId).toBe("p1");

    // Going to the pane took its terminal to the size of the pane. The overview changes it no more.
    await expect.poll(async () => (await probe()).grid[0]).toBeLessThan(started[0]);
    const taken = (await probe()).grid;
    await twice();
    await expectViewVisible(client, "pane-overview");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect((await probe()).grid).toEqual(taken);
    await twice();
    await expect.poll(shown).toBe(false);

    const after = await probe();
    expect(after.keys).toBe("");
    expect(after.grid).toEqual(taken);
  });
});
