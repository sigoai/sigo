import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { chooseMenuItem, clickView, openMenuFrom } from "./desktop-native-ui.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

const SHELL = "shell";
const MOUSE = "mouse";

/** Tracks the mouse, and prints each press of the right button and each Ctrl+click it gets. */
const MOUSE_PROGRAM = `
import os, sys, tty
tty.setraw(0)
sys.stdout.write("\\x1b[?1000h\\x1b[?1006hMOUSE_READY\\r\\n")
sys.stdout.flush()
while True:
    data = os.read(0, 1024)
    for code, name in ((b"<2;", "RIGHT"), (b"<16;", "CONTROL")):
        if code in data and b"M" in data:
            sys.stdout.write("GOT_" + name + "\\r\\n")
            sys.stdout.flush()
`;

test.describe("native Desktop pane menu @desktop-native", () => {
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

  test("a right click in the terminal opens the pane menu, unless its program uses the mouse", async () => {
    test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core.");
    const sigoBin = compiledSigo();
    test.setTimeout(90_000);

    root = mkdtempSync("/tmp/sigo-pane-menu-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "pane-menu", coreSocket);
    const run = await coreRpc(coreSocket, "terminal.run", {
      argv: ["python3", "-u", "-c", MOUSE_PROGRAM],
      cwd: root,
      no_parent: true,
      no_notify: true,
    });
    const { address } = z.object({ address: z.string() }).parse(run.result);
    const block = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });
    await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-menu",
            folder: root,
            tabs: [
              {
                id: "tb-menu",
                root: {
                  id: "row",
                  type: "row",
                  children: [block(SHELL, "t7"), block(MOUSE, address)],
                },
              },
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
    const mouseText = async () => (await client.paneGridText(MOUSE)).text;
    const controlClick = (paneId: string) =>
      client.call("test.window.clickElement", { testId: `pane-surface-${paneId}`, control: true });
    const openMenu = () => client.call("test.ui.openMenu");
    // Reading a pane that is not mounted yet fails.
    await expect(async () => {
      expect(await mouseText()).toContain("MOUSE_READY");
    }).toPass({ timeout: 20_000 });

    // The program gets both clicks, and no menu covers it.
    await clickView(client, `pane-surface-${MOUSE}`, "right");
    await expect.poll(mouseText).toContain("GOT_RIGHT");
    await controlClick(MOUSE);
    await expect.poll(mouseText).toContain("GOT_CONTROL");
    expect(await openMenu()).toEqual({ items: null });

    expect(await openMenuFrom(client, `pane-surface-${SHELL}`, "right")).toEqual(
      expect.arrayContaining(["Split right", "Split down", "Close"]),
    );
    await chooseMenuItem(client, "Split down");
    await expect.poll(async () => (await client.layoutSnapshot()).stagePanes?.length).toBe(3);

    // Ctrl+click is the Mac's other right click.
    await controlClick(SHELL);
    await expect.poll(openMenu).not.toEqual({ items: null });
    await chooseMenuItem(client, "Split right");
    await expect.poll(async () => (await client.layoutSnapshot()).stagePanes?.length).toBe(4);
  });
});
