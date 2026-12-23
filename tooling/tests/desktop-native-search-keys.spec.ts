import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { NativeTerminalInteractions } from "./desktop-native-terminal-client.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Presses real NSEvents: the search field takes its keys from NSH's key monitor and the terminal
// takes them as AppKit's first responder, and neither may leak one to the program.

const PANE = "p-search";
const FIELD = "textInput";

interface Press {
  readonly text: string;
  readonly keyCode: number;
  readonly command?: boolean;
  readonly shift?: boolean;
  readonly option?: boolean;
  /** Sends the key where NSH's key monitor sees it, as a real key press does. */
  readonly throughApplication?: boolean;
}

const KEY = {
  find: { text: "f", keyCode: 3, command: true },
  next: { text: "g", keyCode: 5, command: true },
  previous: { text: "g", keyCode: 5, command: true, shift: true },
  enter: { text: "\r", keyCode: 36, throughApplication: true },
  shiftEnter: { text: "\r", keyCode: 36, shift: true, throughApplication: true },
  escape: { text: "\u001b", keyCode: 53 },
  seven: { text: "7", keyCode: 26 },
  a: { text: "a", keyCode: 0 },
  z: { text: "z", keyCode: 6 },
  // Routing reads the arrow by key code; the automation call only accepts ASCII text.
  wordLeft: { text: "a", keyCode: 123, option: true },
  reboundWordLeft: { text: "u", keyCode: 32, command: true, shift: true },
} as const satisfies Record<string, Press>;

test.describe("native Desktop terminal search keys @desktop-native", () => {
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

  async function openTerminal() {
    root = mkdtempSync("/tmp/sigo-search-keys-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "search-keys", coreSocket);
    const { probe } = core;
    await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-search",
            folder: root,
            tabs: [
              { id: "tb-search", root: { id: PANE, type: "block", content: { terminal: "t7" } } },
            ],
          },
        ],
      },
    });
    session = await launchNativeDesktop(root, {
      coreSocket,
      env: { SIGO_HOST_DAEMON_BIN: compiledSigo(), SIGO_MANAGE_HOST_DAEMON: "1" },
    });
    const { client } = session;
    await expect.poll(async () => (await client.layoutSnapshot()).focusedPaneId).toBe(PANE);
    await expect
      .poll(async () => (await client.paneGridText(PANE)).text, { timeout: 15_000 })
      .toContain("KEYS[]");
    await client.call("test.window.clickTerminal", { paneId: PANE });
    await expect.poll(async () => (await client.paneMetrics(PANE)).controlState).toBe("Controlled");
    return {
      client,
      typed: async () => (await probe()).keys,
      // Names the view that must hold the keyboard, so a key that lands elsewhere fails here.
      press: async (key: Press, holder: string) => {
        await expect
          .poll(() =>
            client.call("test.window.keyDown", {
              windowPaneId: PANE,
              expectedPaneId: holder,
              ...key,
            }),
          )
          .toEqual({ firstResponderPaneId: holder });
      },
    };
  }

  test("steps through matches from the search field and the terminal without typing into the program", async () => {
    test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core.");
    test.setTimeout(90_000);
    const { client, press, typed } = await openTerminal();
    const ux = new NativeTerminalInteractions(client);
    const search = () => ux.search({ paneId: PANE, action: "get" });
    const active = async () => (await search()).activeIndex;

    // The probe draws every byte it reads as hex, so three letters leave three matches of "7a".
    for (let count = 0; count < 3; count += 1) await press(KEY.z, PANE);
    await expect.poll(typed).toBe("7a7a7a");

    // With no search open Shift+Enter belongs to the program, and Command+G does nothing. The
    // letter after them shows that both were handled.
    await press(KEY.shiftEnter, PANE);
    await press(KEY.next, PANE);
    await press(KEY.previous, PANE);
    await press(KEY.z, PANE);
    await expect.poll(typed).toMatch(/^7a7a7a.+7a$/);
    const before = await typed();
    const shiftEnterBytes = before.slice("7a7a7a".length, -"7a".length);

    await expect
      .poll(async () => (await client.paneGridText(PANE)).text)
      .toContain(`KEYS[${before}]`);
    await press(KEY.find, PANE);
    await press(KEY.seven, FIELD);
    await press(KEY.a, FIELD);
    await expect.poll(async () => (await search()).query).toBe("7a");
    const { totalMatches, activeIndex: first } = await search();
    expect(totalMatches).toBeGreaterThanOrEqual(4);
    const second = (first % totalMatches) + 1;

    for (const [forward, back] of [
      [KEY.next, KEY.previous],
      [KEY.enter, KEY.shiftEnter],
    ] as const) {
      await press(forward, FIELD);
      await expect.poll(active).toBe(second);
      await press(back, FIELD);
      await expect.poll(active).toBe(first);
    }

    // The terminal below takes Command+G as well while its search is open.
    await client.call("test.window.clickTerminal", { paneId: PANE });
    await press(KEY.next, PANE);
    await expect.poll(active).toBe(second);
    await press(KEY.previous, PANE);
    await expect.poll(active).toBe(first);
    expect(await typed()).toBe(before);

    // Closing the search gives the keys back.
    await press(KEY.escape, PANE);
    await expect.poll(async () => (await search()).open).toBe(false);
    await press(KEY.shiftEnter, PANE);
    await press(KEY.next, PANE);
    await press(KEY.z, PANE);
    await expect.poll(typed).toBe(`${before}${shiftEnterBytes}7a`);
  });

  test("a rebound terminal editing key works in the terminal and its old key stops", async () => {
    test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core.");
    test.setTimeout(90_000);
    const { client, press, typed } = await openTerminal();

    // Readline's "back one word".
    const wordLeft = "1b62";
    await press(KEY.wordLeft, PANE);
    await expect.poll(typed).toBe(wordLeft);

    await client.call("shortcuts.savePreferences", {
      preferences: {
        version: 3,
        host: "desktop",
        platform: "macos",
        autoCopy: false,
        bindings: [
          {
            action: "word-left",
            scope: "terminal",
            kind: "bind",
            trigger: { kind: "character", key: "u", modifiers: ["Shift", "Meta"] },
          },
        ],
      },
    });
    await expect
      .poll(async () => JSON.stringify(await client.call("shortcuts.snapshot")))
      .toContain('"shift+cmd+u"');

    await press(KEY.reboundWordLeft, PANE);
    await expect.poll(typed).toBe(`${wordLeft}${wordLeft}`);
    // The old key is ordinary program input now, not the command.
    await press(KEY.wordLeft, PANE);
    await press(KEY.z, PANE);
    await expect.poll(typed).toMatch(/7a$/);
    expect((await typed()).slice(wordLeft.length * 2)).not.toContain(wordLeft);
  });
});
