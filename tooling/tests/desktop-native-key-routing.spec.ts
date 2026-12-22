import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { NativeTerminalInteractions } from "./desktop-native-terminal-client.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Presses real NSEvents in a focused terminal. `shortcuts.dispatchKey` and `pane.copy` skip AppKit's
// first responder, menu bar and NSH key monitor, so they cannot show that a key reaches its command.

const PANE = "p-keys";
const SECOND_TAB_PANE = "p-second";

interface Press {
  readonly text: string;
  readonly keyCode: number;
  readonly command?: boolean;
  readonly shift?: boolean;
  readonly option?: boolean;
  readonly control?: boolean;
}

const KEY = {
  copy: { text: "c", keyCode: 8, command: true },
  paste: { text: "v", keyCode: 9, command: true },
  find: { text: "f", keyCode: 3, command: true },
  sidebar: { text: "b", keyCode: 11, command: true },
  zoomPane: { text: "\r", keyCode: 36, command: true, shift: true },
  fontUp: { text: "=", keyCode: 24, command: true },
  fontReset: { text: "0", keyCode: 29, command: true },
  copyId: { text: ".", keyCode: 47, command: true },
  nextTab: { text: "}", keyCode: 30, command: true, shift: true },
  leaveInput: { text: "\u001b", keyCode: 53, shift: true },
  enter: { text: "\r", keyCode: 36 },
  letter: { text: "z", keyCode: 6 },
  // Routing reads these by key code; the automation call only accepts ASCII text.
  lineStart: { text: "a", keyCode: 123, command: true },
  wordLeft: { text: "a", keyCode: 123, option: true },
  deleteLine: { text: "a", keyCode: 51, command: true },
} as const satisfies Record<string, Press>;

test.describe("native Desktop key routing @desktop-native", () => {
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

  test("runs clipboard, terminal and workbench shortcuts from a focused terminal", async () => {
    test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core.");
    const sigoBin = compiledSigo();
    test.setTimeout(90_000);

    root = mkdtempSync("/tmp/sigo-key-routing-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "key-routing", coreSocket, {
      extraTerminals: ["second-tab"],
    });
    const probe = core.probe;
    const [second] = core.extraAddresses;
    if (!second) throw new Error("Missing second terminal");
    const tab = (id: string, pane: string, terminal: string) => ({
      id,
      root: { id: pane, type: "block", content: { terminal } },
    });
    await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-keys",
            folder: root,
            tabs: [tab("tb-keys", PANE, "t7"), tab("tb-second", SECOND_TAB_PANE, second)],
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
    const press = async (key: Press, pane = PANE) => {
      await expect
        .poll(() =>
          client.call("test.window.keyDown", {
            windowPaneId: pane,
            expectedPaneId: pane,
            ...key,
          }),
        )
        .toEqual({ firstResponderPaneId: pane });
    };
    const access = async () => (await ux.accessibility(PANE)).keyboardAccess;
    const fontSize = async () => (await ux.font()).sizePx;
    const typed = async () => (await probe()).keys;

    await expect.poll(async () => (await client.layoutSnapshot()).focusedPaneId).toBe(PANE);
    await expect
      .poll(async () => (await client.paneGridText(PANE)).text, { timeout: 15_000 })
      .toContain("KEYS[]");
    await client.call("test.window.clickTerminal", { paneId: PANE });

    // A terminal takes input only once this app controls it.
    await expect.poll(async () => (await client.paneMetrics(PANE)).controlState).toBe("Controlled");

    // Cmd+V pastes once into the program.
    await ux.clipboardSet({ kind: "text", text: "你好" });
    await press(KEY.paste);
    const pasted = Buffer.from("你好").toString("hex");
    await expect.poll(typed).toBe(pasted);

    // Cmd+C copies the selection and sends nothing; without one it leaves the clipboard alone.
    const { lines } = await client.paneGridText(PANE);
    const row = lines.findIndex((line) => line.includes("KEYS["));
    await ux.select({
      paneId: PANE,
      action: "range",
      startCol: 0,
      startRow: row,
      endCol: 3,
      endRow: row,
    });
    await press(KEY.copy);
    await ux.select({ paneId: PANE, action: "clear" });
    await press(KEY.copy);
    await press(KEY.paste);
    const copied = lines[row]?.slice(0, 4) ?? "";
    const afterCopy = `${pasted}${Buffer.from(copied).toString("hex")}`;
    await expect.poll(typed).toBe(afterCopy);

    // Line editing sends readline bytes.
    await press(KEY.lineStart);
    await press(KEY.wordLeft);
    await press(KEY.deleteLine);
    const afterEditing = `${afterCopy}011b6215`;
    await expect.poll(typed).toBe(afterEditing);

    // Shift+Escape reviews output: keys stay local until Enter resumes input.
    await press(KEY.leaveInput);
    await expect.poll(access).toBe("output");
    await press(KEY.letter);
    await press(KEY.enter);
    await expect.poll(access).toBe("input");

    // Terminal and workbench commands run without reaching the program.
    expect(await fontSize()).toBe(14);
    await press(KEY.fontUp);
    // The font steps through 14, 16, 18: a second run of the command would reach 18.
    await expect.poll(fontSize).toBe(16);
    await press(KEY.fontReset);
    await expect.poll(fontSize).toBe(14);

    const collapsed = (await client.layoutSnapshot()).sidebarCollapsed;
    await press(KEY.sidebar);
    await expect
      .poll(async () => (await client.layoutSnapshot()).sidebarCollapsed)
      .toBe(!collapsed);
    await press(KEY.sidebar);
    await expect.poll(async () => (await client.layoutSnapshot()).sidebarCollapsed).toBe(collapsed);

    await press(KEY.copyId);
    await expect
      .poll(() => client.call("layout.clipboard"))
      .toMatchObject({ text: expect.stringContaining("t7") });
    expect(await typed()).toBe(afterEditing);

    await press(KEY.nextTab);
    await expect
      .poll(async () => (await client.layoutSnapshot()).focusedPaneId)
      .toBe(SECOND_TAB_PANE);
    await press(KEY.letter, SECOND_TAB_PANE);
    await expect.poll(async () => (await core?.probeExtra?.(0))?.keys).toBe("7a");

    // Cmd+F moves the keyboard to the search field.
    await press(KEY.find, SECOND_TAB_PANE);
    await expect
      .poll(async () => (await ux.search({ paneId: SECOND_TAB_PANE, action: "get" })).open)
      .toBe(true);
  });
});
