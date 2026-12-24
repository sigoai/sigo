import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { coreRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { NativeTerminalInteractions } from "./desktop-native-terminal-client.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// The notice at the top of local history (`TerminalViewport`, states `earliest` and `trimmed`),
// reached with the keyboard and the wheel in a real window over a real PTY (SIGO-1225).

const PANE = "probe-pane";
const NOTICE = `terminal-history-boundary-${PANE}`;

/** Prints whatever is appended to a file, and logs the PTY size at start and on every SIGWINCH. */
const PROGRAM = String.raw`
import os, signal, sys, time
source, sizes = sys.argv[1], sys.argv[2]
def log_size(*_):
    cols, rows = os.get_terminal_size(0)
    with open(sizes, "a") as log:
        log.write(f"{cols}x{rows}\n")
signal.signal(signal.SIGWINCH, log_size)
log_size()
with open(source, "rb") as stream:
    while True:
        chunk = stream.read(65536)
        if chunk:
            sys.stdout.buffer.write(chunk)
            sys.stdout.buffer.flush()
        else:
            time.sleep(0.04)
`;

// Shortcuts read these by key code; the automation call only accepts ASCII text.
const SCROLL_TOP = { text: "a", keyCode: 115, command: true } as const;
const SCROLL_BOTTOM = { text: "a", keyCode: 119, command: true } as const;

const lines = (label: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${label}-${String(i).padStart(5, "0")}\r\n`).join("");

test.describe("terminal history boundary @desktop-native", () => {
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

  test("scrolling to the top says whether earlier output was dropped and never resizes the PTY", async () => {
    test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core.");
    const sigoBin = compiledSigo();
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1225-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "history-boundary", coreSocket);

    const source = join(root, "output.bin");
    const sizesFile = join(root, "sizes.log");
    writeFileSync(source, `${lines("EARLY", 200)}EARLY_DONE\r\n`);
    const run = await coreRpc(coreSocket, "terminal.run", {
      argv: ["python3", "-u", "-c", PROGRAM, source, sizesFile],
      cwd: root,
      name: "output-probe",
      no_parent: true,
      no_notify: true,
    });
    const { address } = z.object({ address: z.string() }).parse(run.result);
    await seedSinglePaneSpace(coreSocket, address);

    session = await launchNativeDesktop(root, {
      coreSocket,
      env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
    });
    const { client } = session;
    const ux = new NativeTerminalInteractions(client);
    const gridText = async () => (await client.paneGridText(PANE)).text;
    const sizes = () => readFileSync(sizesFile, "utf8").trim().split("\n");
    /** What screen readers hear for the notice; `null` while no window shows it. */
    const notice = async () =>
      z
        .object({ label: z.string().nullable() })
        .parse(await client.call("test.window.elementLabel", { testId: NOTICE })).label;
    const press = (key: typeof SCROLL_TOP | typeof SCROLL_BOTTOM) =>
      expect
        .poll(() =>
          client.call("test.window.keyDown", { windowPaneId: PANE, expectedPaneId: PANE, ...key }),
        )
        .toEqual({ firstResponderPaneId: PANE });

    await expect
      .poll(async () => (await client.snapshot()).panes.length, { timeout: 20_000 })
      .toBe(1);
    await expect.poll(gridText, { timeout: 25_000 }).toContain("EARLY_DONE");
    await client.call("test.window.clickTerminal", { paneId: PANE });
    await expect.poll(async () => (await client.paneMetrics(PANE)).controlState).toBe("Controlled");

    // The window takes its size once. Everything after this must leave the PTY alone.
    let settled = "";
    await expect
      .poll(
        async () => {
          const { cols, rows } = await client.paneMetrics(PANE);
          const seen = sizes().join();
          const stable = seen === settled && sizes().at(-1) === `${cols}x${rows}`;
          settled = seen;
          return stable;
        },
        { timeout: 15_000, intervals: [750] },
      )
      .toBe(true);
    const sizesBefore = sizes();
    expect(await notice()).toBeNull();

    await press(SCROLL_TOP);
    await expect.poll(gridText).toContain("EARLY-00000");
    await expect.poll(notice).toBe("Earliest available output");

    // The wheel leaves the top and comes back to it.
    await ux.scroll({ paneId: PANE, action: "wheel", deltaY: -90 });
    await expect.poll(notice).toBeNull();
    await ux.scroll({ paneId: PANE, action: "wheel", deltaY: 9_000 });
    await expect.poll(notice).toBe("Earliest available output");

    // A full-screen program that starts while the notice shows takes it away.
    appendFileSync(source, "\u001b[?1049hALT_SCREEN");
    await expect.poll(gridText).toContain("ALT_SCREEN");
    await expect.poll(notice).toBeNull();
    appendFileSync(source, "\u001b[?1049l");
    await expect.poll(gridText).not.toContain("ALT_SCREEN");
    await press(SCROLL_BOTTOM);
    await expect.poll(notice).toBeNull();

    // More output than this device keeps drops the earliest lines.
    appendFileSync(source, `${lines("LATER", 14_000)}LATER_DONE\r\n`);
    await expect.poll(gridText, { timeout: 30_000 }).toContain("LATER_DONE");
    await press(SCROLL_TOP);
    await expect.poll(notice).toBe("Earlier output exceeded retention limit");
    expect(await gridText()).not.toContain("EARLY-00000");

    await press(SCROLL_BOTTOM);
    await expect.poll(notice).toBeNull();
    expect(sizes()).toEqual(sizesBefore);
  });
});
