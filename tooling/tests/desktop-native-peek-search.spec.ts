import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { NativeTerminalInteractions } from "./desktop-native-terminal-client.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Presses real NSEvents: the terminal below the Peek, the Peek and its search field compete for
// AppKit's first responder, which `pane.search` and the layout intents never touch.

const MAIN = "p-main";
const PEEK = "__sigo_peek__";
const FIELD = "textInput";

const KEY = {
  find: { text: "f", keyCode: 3, command: true },
  escape: { text: "\u001b", keyCode: 53 },
  k: { text: "k", keyCode: 40 },
  e: { text: "e", keyCode: 14 },
  y: { text: "y", keyCode: 16 },
  s: { text: "s", keyCode: 1 },
  z: { text: "z", keyCode: 6 },
} as const;

test.describe("native Desktop Terminal Peek search @desktop-native", () => {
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

  test("searches the peeked terminal without taking control, and Escape closes the search first", async () => {
    test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core.");
    const sigoBin = compiledSigo();
    test.setTimeout(90_000);

    root = mkdtempSync("/tmp/sigo-peek-search-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "peek-search", coreSocket, {
      extraTerminals: ["peek-target"],
    });
    const { probe, probeExtra } = core;
    const [target] = core.extraAddresses;
    if (!target || !probeExtra) throw new Error("Missing Peek terminal");
    await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-main",
            folder: root,
            tabs: [
              { id: "tb-main", root: { id: MAIN, type: "block", content: { terminal: "t7" } } },
            ],
          },
        ],
      },
    });
    session = await launchNativeDesktop(root, {
      coreSocket,
      env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
    });
    const { client } = session;
    const ux = new NativeTerminalInteractions(client);
    // Names the view that must hold the keyboard, so a key that lands elsewhere fails here.
    const press = async (key: { text: string; keyCode: number }, holder: string) => {
      await expect
        .poll(() =>
          client.call("test.window.keyDown", {
            windowPaneId: MAIN,
            expectedPaneId: holder,
            ...key,
          }),
        )
        .toEqual({ firstResponderPaneId: holder });
    };
    const search = (paneId: string) => ux.search({ paneId, action: "get" });
    const searchBar = (paneId = PEEK) =>
      client.call("test.window.elementLabel", { testId: `terminal-search-${paneId}` });
    const peek = async () => (await client.layoutSnapshot()).peek;
    const peekKeys = async () => (await probeExtra(0))?.keys;
    const openPeek = async () => {
      await client.layoutDispatchIntent({
        type: "openPeek",
        terminalId: target,
        title: "Peek target",
      });
      await expect
        .poll(async () => (await client.paneGridText(PEEK)).text, { timeout: 15_000 })
        .toContain("KEYS[");
      await expect.poll(async () => (await peek()).loading).toBe(false);
    };

    await expect.poll(async () => (await client.layoutSnapshot()).focusedPaneId).toBe(MAIN);
    await expect
      .poll(async () => (await client.paneGridText(MAIN)).text, { timeout: 15_000 })
      .toContain("KEYS[]");
    await client.call("test.window.clickTerminal", { paneId: MAIN });

    // The Peek holds the keyboard from the moment it opens, so Cmd+F searches it.
    await openPeek();
    await press(KEY.find, PEEK);
    await expect.poll(searchBar).toEqual({ label: "Find in terminal" });
    expect((await search(MAIN)).open).toBe(false);

    for (const key of [KEY.k, KEY.e, KEY.y, KEY.s]) await press(key, FIELD);
    await expect.poll(async () => (await search(PEEK)).query).toBe("keys");
    const shown = (await client.paneGridText(PEEK)).text.match(/keys/gi)?.length ?? 0;
    expect(shown).toBeGreaterThan(0);
    expect((await search(PEEK)).totalMatches).toBe(shown);

    // The first Escape leaves the Peek open and gives it the keyboard back.
    await press(KEY.escape, FIELD);
    await expect.poll(searchBar).toEqual({ label: null });
    expect((await search(PEEK)).open).toBe(false);
    expect((await peek()).open).toBe(true);

    // Searching only looks: no byte reached the program and nobody took control.
    expect((await peek()).controlMode).toBe("Observing");
    expect((await client.paneMetrics(PEEK)).controlState).toBe("Observing");
    expect(await peekKeys()).toBe("");

    // The second Escape closes the Peek, and the terminal below gets the keyboard back.
    await press(KEY.escape, PEEK);
    await expect.poll(async () => (await peek()).open).toBe(false);
    expect(await peekKeys()).toBe("");
    await press(KEY.z, MAIN);
    await expect.poll(async () => (await probe()).keys).toBe("7a");

    // After the first key takes control, Escape closes an open search, then belongs to the program.
    await openPeek();
    await press(KEY.z, PEEK);
    await expect.poll(peekKeys).toBe("7a");
    await expect.poll(async () => (await peek()).controlMode).toBe("Controlled");
    await press(KEY.find, PEEK);
    await press(KEY.escape, FIELD);
    await expect.poll(async () => (await search(PEEK)).open).toBe(false);
    expect(await peekKeys()).toBe("7a");
    await press(KEY.escape, PEEK);
    await expect.poll(peekKeys).toBe("7a1b");
    expect((await peek()).open).toBe(true);

    // The same holds when the terminal has the keyboard while its search is still open.
    await press(KEY.find, PEEK);
    await expect.poll(searchBar).toEqual({ label: "Find in terminal" });
    await client.call("test.window.clickTerminal", { paneId: PEEK });
    await press(KEY.escape, PEEK);
    await expect.poll(async () => (await search(PEEK)).open).toBe(false);
    expect(await peekKeys()).toBe("7a1b");
    await press(KEY.escape, PEEK);
    await expect.poll(peekKeys).toBe("7a1b1b");
    expect((await probe()).keys).toBe("7a");

    // An ordinary pane follows the same rule. It has the keyboard again without a click; one sent
    // now could still land on the Peek, whose view leaves the window a moment later.
    await client.layoutDispatchIntent({ type: "closePeek" });
    await expect.poll(async () => (await peek()).open).toBe(false);
    await press(KEY.find, MAIN);
    await expect.poll(async () => (await search(MAIN)).open).toBe(true);
    // The field takes the keyboard when it is drawn, so an earlier click would lose it again.
    await expect.poll(() => searchBar(MAIN)).toEqual({ label: "Find in terminal" });
    await client.call("test.window.clickTerminal", { paneId: MAIN });
    await press(KEY.escape, MAIN);
    await expect.poll(async () => (await search(MAIN)).open).toBe(false);
    expect((await probe()).keys).toBe("7a");
    await press(KEY.escape, MAIN);
    await expect.poll(async () => (await probe()).keys).toBe("7a1b");
  });
});
