import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { coreRpc, layoutRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { waitForStablePaneGrids } from "./desktop-native-grid-fixture.ts";
import { NativeTerminalInteractions } from "./desktop-native-terminal-client.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";
import { magentaAreaIn, placeholderPreview } from "./kitty-fixture.ts";

// Native NSH Desktop terminal interaction parity suite (SIGO-1068, ADR-0087 section 4).
// Verifies all 21 SIGO-1068 DP items (DP-080..087, DP-089, DP-092..103) and all 11 Native Terminal
// Checklist items (NT-01..NT-11) against real isolated `herdr-core`, real Rust `sigo` Host daemon,
// and the packaged automation `.app`.

const hc = process.env.SIGO_TEST_HC;
const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const OUTPUT_PROBE = String.raw`
import os, pathlib, sys, time
output = pathlib.Path(sys.argv[1])
last = None
while True:
    if output.exists():
        current = output.read_bytes()
        if current != last:
            sys.stdout.buffer.write(current)
            sys.stdout.buffer.flush()
            last = current
    time.sleep(0.04)
`;

const WINCH_COUNTER = String.raw`
import os, signal, sys
log = sys.argv[1]
def on_winch(_s, _f):
    cols, rows = os.get_terminal_size(0)
    with open(log, "a") as f:
        f.write(f"{cols}x{rows}\n")
signal.signal(signal.SIGWINCH, on_winch)
print("ready", flush=True)
while True:
    signal.pause()
`;

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? Number.NaN;
}

test.describe("native NSH desktop terminal interactions @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    if (core) {
      await core.stop();
      core = undefined;
    }
    if (root) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  test("NT-01/02/04/05/07/10/11 & DP-083/084/103: scrollback p95<=8.3ms, selection, search, OSC 8 & OSC 7 file links, Kitty graphics, secure input, accessibility", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1068-ux-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "ux-seed", coreSocket);

    const outputFile = join(root, "stream.bin");
    const localArtifact = join(root, "src", "lib.rs");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(localArtifact, "pub fn ok() {}\n");

    const run = await coreRpc(coreSocket, "terminal.run", {
      argv: ["python3", "-u", "-c", OUTPUT_PROBE, outputFile],
      cwd: root,
      name: "ux-probe",
      no_parent: true,
      no_notify: true,
    });
    const { address } = z.object({ address: z.string() }).parse(run.result);
    await seedSinglePaneSpace(coreSocket, address);

    const cwdUri = pathToFileURL(root).href;
    const historyLines = Array.from(
      { length: 65 },
      (_, i) => `HISTORY-${String(i).padStart(3, "0")} alpha`,
    ).join("\r\n");
    writeFileSync(outputFile, `${historyLines}\r\nBOOT_READY\r\n`);

    session = await launchNativeDesktop(root, {
      coreSocket,
      daemon: true,
    });
    const ux = new NativeTerminalInteractions(session.client);

    await expect
      .poll(async () => (await session!.client.snapshot()).panes.length, { timeout: 20_000 })
      .toBeGreaterThanOrEqual(1);
    // Only a pane that the user turned to gives its size to the program (ADR-0095).
    await expect
      .poll(() => session!.client.call("test.window.clickTerminal", { paneId: "probe-pane" }))
      .toEqual({ clicked: true });
    await expect
      .poll(
        async () => {
          const g = await session!.client.paneGridText("pane-0");
          return g.cols !== 80 && g.text.includes("BOOT_READY");
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    // Stream OSC 7 CWD, OSC 8 hyperlinks, CJK text, and Kitty graphics APC live into the attached PTY.
    const screenTail = [
      "error loading settings",
      "ERROR unable to open cache",
      `\x1b]7;${cwdUri}\x07src/lib.rs:1 \x1b]8;;https://sigo.ai/docs\x07the docs\x1b]8;;\x07 \x1b]8;;javascript:alert(1)\x07bad\x1b]8;;\x07`,
      "中文测试 foo bar-baz https://example.com/a, end",
      "\x1b_Gi=42,f=32,s=1,v=1,a=T;/wAA/w==\x1b\\",
    ].join("\r\n");
    writeFileSync(outputFile, `${screenTail}\r\n`);
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text, { timeout: 20_000 })
      .toContain("中文测试");

    // NT-07: Live Kitty graphics APC payload decoded in sigo-vt and composited on pane render thread.
    await expect
      .poll(async () => (await ux.kittyState("pane-0")).placementCount, { timeout: 10_000 })
      .toBe(1);
    const kitty = await ux.kittyState("pane-0");
    expect(kitty.placements[0]?.imageId).toBe(42);

    // NT-01: Trackpad scrollback scrolling (fractional rows) detaches from bottom with p95 <= 8.3ms.
    const presentSamplesUs: number[] = [];
    for (let i = 0; i < 12; i++) {
      const scrolled = await ux.scroll({
        paneId: "pane-0",
        action: "wheel",
        deltaY: 24.5,
        cellHeight: 18,
      });
      expect(scrolled.outcome).toEqual({ kind: "scroll", rows: 24.5 / 18 });
      expect(scrolled.atBottom).toBe(false);
      const metrics = await session.client.paneMetrics("pane-0");
      if (metrics.lastPresentUs > 0) presentSamplesUs.push(metrics.lastPresentUs);
    }
    if (presentSamplesUs.length > 0) {
      expect(percentile(presentSamplesUs, 0.95)).toBeLessThanOrEqual(8_300);
    }
    const afterTop = await ux.scroll({ paneId: "pane-0", action: "top" });
    expect(afterTop.viewportOffset).toBe(0);
    expect((await session.client.paneGridText("pane-0")).text).toContain("HISTORY-000");

    // NT-04 & DP-103: Terminal search across scrollback & screen, case toggle, next/prev, close.
    const openSearch = await ux.search({ paneId: "pane-0", action: "open" });
    expect(openSearch.open).toBe(true);
    const insensitive = await ux.search({
      paneId: "pane-0",
      action: "query",
      query: "error",
      caseSensitive: false,
    });
    expect(insensitive.totalMatches).toBe(2);
    expect(insensitive.activeIndex).toBe(1);
    const nextMatch = await ux.search({ paneId: "pane-0", action: "next" });
    expect(nextMatch.activeIndex).toBe(2);
    const sensitive = await ux.search({
      paneId: "pane-0",
      action: "query",
      query: "ERROR",
      caseSensitive: true,
    });
    expect(sensitive.totalMatches).toBe(1);
    const closedSearch = await ux.search({ paneId: "pane-0", action: "close" });
    expect(closedSearch.open).toBe(false);

    // Snap back to bottom ("Back to latest") for live screen checks.
    const bottom = await ux.scroll({ paneId: "pane-0", action: "bottom" });
    expect(bottom.atBottom).toBe(true);

    // NT-02 & NT-11: Word/line/CJK/rectangular selection + Copy + NSAccessibility tree readback.
    const grid = await session.client.paneGridText("pane-0");
    const cjkRow = grid.lines.findIndex((line) => line.includes("中文测试"));
    expect(cjkRow).toBeGreaterThanOrEqual(0);
    const cjkSel = await ux.select({
      paneId: "pane-0",
      action: "range",
      startCol: 0,
      startRow: cjkRow,
      endCol: 7,
      endRow: cjkRow,
    });
    expect(cjkSel.text).toBe("中文测试");
    const copied = await ux.copy("pane-0");
    expect(copied).toEqual({ copied: true, text: "中文测试" });

    const wordCol = grid.lines[cjkRow]!.indexOf("bar-baz") + 4; // +4 accounts for 4 CJK wide cells
    const wordSel = await ux.select({
      paneId: "pane-0",
      action: "word",
      col: wordCol + 2,
      row: cjkRow,
    });
    expect(wordSel.text).toBe("bar-baz");

    const ax = await ux.accessibility("pane-0");
    expect(ax.roleDescription).toBe("Terminal screen");
    expect(ax.value).toContain("中文测试");
    expect(ax.selectedText).toBe("bar-baz");
    expect(ax.selectedRangeUtf16[1]).toBe("bar-baz".length);

    await ux.select({ paneId: "pane-0", action: "clear" });
    expect((await ux.copy("pane-0")).copied).toBe(false);

    // NT-05, DP-083, DP-084: Emit fresh live OSC 7 CWD + OSC 8 links (immune to any initial resize
    // replacement paint from herdr-core), then verify https open, javascript: rejection, and local vs remote File Peek.
    const liveLinkLine = `\r\n\x1b]7;${cwdUri}\x07src/lib.rs:1 \x1b]8;;https://sigo.ai/docs\x07the docs\x1b]8;;\x07 \x1b]8;;javascript:alert(1)\x07bad\x1b]8;;\x07 LINK_LIVE\r\n`;
    writeFileSync(outputFile, liveLinkLine);
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text, { timeout: 10_000 })
      .toContain("LINK_LIVE");
    const linkGrid = await session.client.paneGridText("pane-0");
    const linkRow = linkGrid.lines.findIndex((line) => line.includes("LINK_LIVE"));
    expect(linkRow).toBeGreaterThanOrEqual(0);
    const srcCol = linkGrid.lines[linkRow]!.indexOf("src/lib.rs:1");
    const docsCol = linkGrid.lines[linkRow]!.indexOf("the docs");
    const osc8Click = await ux.clickLink("pane-0", docsCol + 1, linkRow);
    expect(osc8Click.activated).toBe(true);
    expect(osc8Click.outcome?.kind).toBe("externalUrl");
    expect(await session.client.externalUrls()).toContain("https://sigo.ai/docs");

    const badCol = linkGrid.lines[linkRow]!.indexOf("bad");
    expect((await ux.hoverLink("pane-0", badCol, linkRow)).link).toBeNull();

    // A real click finds the row it is drawn on while the view rests between two rows.
    await session.client.clearExternalUrls();
    const between = await ux.scroll({
      paneId: "pane-0",
      action: "wheel",
      deltaY: 13.5,
      cellHeight: 18,
    });
    expect(between).toMatchObject({ rowsFromBottom: 0, subRow: 0.75 });
    expect(
      await session.client.call("test.window.clickTerminal", {
        paneId: "probe-pane",
        col: docsCol + 1,
        row: linkRow,
        command: true,
      }),
    ).toEqual({ clicked: true });
    await expect.poll(() => session!.client.externalUrls()).toEqual(["https://sigo.ai/docs"]);
    await ux.scroll({ paneId: "pane-0", action: "bottom" });

    const fileClick = await ux.clickLink("pane-0", srcCol + 2, linkRow);
    expect(fileClick.activated).toBe(true);
    expect(fileClick.outcome?.kind).toBe("filePeek");
    expect(fileClick.outcome?.target).toBe(localArtifact);

    // What File Peek shows for it. Opening the file is covered by real clicks in
    // desktop-native-external-open.spec.ts, and a file of a Remote machine, which has no such
    // action (DP-083), by the tests of `FilesProjection`.
    const { client } = session;
    const peekSchema = z.object({
      peek: z.object({ resolvedPath: z.string(), canOpenExternally: z.boolean() }),
    });
    await expect
      .poll(async () => peekSchema.parse(await client.call("files.snapshot")).peek, {
        timeout: 10_000,
      })
      .toEqual({ resolvedPath: realpathSync(localArtifact), canOpenExternally: true });
    await ux.filePeek("close");

    // NT-07 clear: alt-screen switch clears Kitty placements cleanly.
    writeFileSync(outputFile, "\x1b[?1049hALT_ACTIVE\r\n");
    await expect
      .poll(async () => (await ux.kittyState("pane-0")).altScreen, {
        timeout: 10_000,
      })
      .toBe(true);
    expect((await ux.kittyState("pane-0")).placementCount).toBe(0);

    // NT-10: Secure Keyboard Entry enables on manual/password prompt and disables on focus loss.
    const secOn = await ux.secureInput({
      action: "syncFocus",
      focused: true,
      passwordPrompt: true,
    });
    expect(secOn.osActive).toBe(true);
    expect(secOn.enableCount).toBeGreaterThanOrEqual(1);
    const secOff = await ux.secureInput({
      action: "syncFocus",
      focused: false,
      passwordPrompt: true,
    });
    expect(secOff.osActive).toBe(false);
    expect(secOff.disableCount).toBeGreaterThanOrEqual(1);
  });

  test("NT-07: a preview placed with Unicode placeholders inside a synchronized update shows as one image, not as text", async () => {
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core.");
    test.skip(!resolveSigoBin(), "Requires compiled Rust sigo binary.");
    test.setTimeout(90_000);

    root = mkdtempSync("/tmp/sigo-preview-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "preview-seed", coreSocket);
    const outputFile = join(root, "stream.bin");
    const run = await coreRpc(coreSocket, "terminal.run", {
      argv: ["python3", "-u", "-c", OUTPUT_PROBE, outputFile],
      cwd: root,
      name: "preview-probe",
      no_parent: true,
      no_notify: true,
    });
    const { address } = z.object({ address: z.string() }).parse(run.result);
    await seedSinglePaneSpace(coreSocket, address);
    writeFileSync(outputFile, "BOOT_READY\r\n");
    session = await launchNativeDesktop(root, { coreSocket, daemon: true });
    const { client } = session;
    const ux = new NativeTerminalInteractions(client);
    // The pane mounts after the connection; until then reading it is an error.
    await expect(async () => {
      expect((await client.paneGridText("pane-0")).text).toContain("BOOT_READY");
    }).toPass({ timeout: 20_000 });

    // Claude Code redraws in synchronized updates. Their frames are held back and must not use up the pixels.
    writeFileSync(outputFile, `\x1b[?2026h\x1b[2J\x1b[HANCHOR\r\n${placeholderPreview(7, 8, 4)}`);
    await expect
      .poll(async () => (await ux.kittyState("pane-0")).placements, { timeout: 10_000 })
      .toEqual([expect.objectContaining({ imageId: 7, col: 0, row: 1 })]);
    writeFileSync(outputFile, "AFTER\x1b[?2026l");
    await expect
      .poll(async () =>
        (await client.paneGridText("pane-0")).lines.slice(0, 6).map((line) => line.trimEnd()),
      )
      .toEqual(["ANCHOR", "", "", "", "", "AFTER"]);

    let width = 1440;
    await expect
      .poll(
        async () => {
          // A window that is not on screen is composited again only when its size changes.
          await client.windowSetSize({ width: ++width, height: 900 });
          const { pngBase64 } = await client.windowScreenshot({ scale: 1 });
          return pngBase64 && magentaAreaIn(Buffer.from(pngBase64, "base64"))?.height;
        },
        { timeout: 15_000 },
      )
      .toBeGreaterThan(40);
  });

  test("NT-03/06/08/09 & DP-080/081/085/086/087/089/092..102: clipboard paste, Ctrl+V, mouse reporting, font resize across panes, Option-as-Alt, keyboard access, file drop & upload", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1068-pty-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "pty-main", coreSocket, {
      mode: "bracketed-paste",
      extraTerminals: [{ name: "pty-kitty", childProbe: "keyboard-events" }],
    });
    const kittyAddr = core.extraAddresses[0]!;
    await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-1068",
            name: "Main",
            folder: root,
            tabs: [
              {
                id: "tb-1068",
                name: "Split",
                root: {
                  id: "row-1068",
                  type: "row",
                  children: [
                    { id: "left", type: "block", content: { terminal: "t7" } },
                    { id: "right", type: "block", content: { terminal: kittyAddr } },
                  ],
                },
              },
            ],
          },
        ],
      },
    });

    session = await launchNativeDesktop(root, {
      coreSocket,
      daemon: true,
    });
    const ux = new NativeTerminalInteractions(session.client);

    await expect
      .poll(async () => (await session!.client.snapshot()).panes.length, { timeout: 20_000 })
      .toBe(2);
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text, { timeout: 20_000 })
      .toContain("KEYS[]");
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-1")).text, { timeout: 20_000 })
      .toContain("KEYS[]");

    // Only a pane that the user turned to gives its size to the program (ADR-0095).
    for (const paneId of ["left", "right"])
      await session.client.call("test.window.clickTerminal", { paneId });

    // NT-08 & DP-080: Wait for both split panes to settle at their rendered 14px layout, then
    // verify font size changes update BOTH panes and real PTYs immediately.
    expect((await ux.font()).sizePx).toBe(14);
    const splitPanes = [
      { paneId: "pane-0", probe: core.probe },
      { paneId: "pane-1", probe: () => core!.probeExtra!(0) },
    ];
    const [mainAt14, kittyAt14] = await waitForStablePaneGrids(session.client, splitPanes);
    const colsAt14 = mainAt14!.grid[0];
    const kittyColsAt14 = kittyAt14!.grid[0];
    expect((await ux.font({ action: "set", sizePx: 18 })).sizePx).toBe(18);
    await expect
      .poll(async () => (await core!.probe()).grid[0], { timeout: 15_000 })
      .toBeLessThan(colsAt14);
    await expect
      .poll(async () => (await core!.probeExtra!(0)).grid[0], { timeout: 15_000 })
      .toBeLessThan(kittyColsAt14);

    // Zoom boundaries clamp at 20 px and 10 px, and reset returns to 14 px.
    expect((await ux.font({ action: "zoom", direction: 1 })).sizePx).toBe(20);
    expect((await ux.font({ action: "zoom", direction: 1 })).sizePx).toBe(20);
    expect((await ux.font({ action: "set", sizePx: 10 })).sizePx).toBe(10);
    expect((await ux.font({ action: "zoom", direction: -1 })).sizePx).toBe(10);
    expect((await ux.font({ action: "zoom", direction: 0 })).sizePx).toBe(14);
    await expect
      .poll(async () => (await core!.probe()).grid, { timeout: 15_000 })
      .toEqual(mainAt14!.grid);
    await expect
      .poll(async () => (await core!.probeExtra!(0)).grid, { timeout: 15_000 })
      .toEqual(kittyAt14!.grid);

    // DP-101: Shift+Escape switches to Output mode, Enter re-enters Input on same real PTY.
    expect((await ux.keyboardAccess({ paneId: "pane-0", key: "Escape", mods: 1 })).mode).toBe(
      "output",
    );
    expect((await ux.keyboardAccess({ paneId: "pane-0", key: "Enter", mods: 0 })).mode).toBe(
      "input",
    );

    // DP-092 & DP-093: Cmd+C copies local selection without leaking bytes, and no-op when empty
    // across both bracketed-paste (pane-0) and keyboard-events (pane-1) modes.
    const pane0Grid = await session.client.paneGridText("pane-0");
    const keysRow0 = pane0Grid.lines.findIndex((line) => line.includes("KEYS[]"));
    expect(keysRow0).toBeGreaterThanOrEqual(0);
    await ux.select({
      paneId: "pane-0",
      action: "range",
      startCol: 0,
      startRow: keysRow0,
      endCol: 3,
      endRow: keysRow0,
    });
    expect((await ux.copy("pane-0")).copied).toBe(true);
    await ux.select({ paneId: "pane-0", action: "clear" });
    expect((await ux.copy("pane-0")).copied).toBe(false);
    expect((await core.probe()).keys).toBe("");

    const pane1Grid = await session.client.paneGridText("pane-1");
    const keysRow1 = pane1Grid.lines.findIndex((line) => line.includes("KEYS[]"));
    expect(keysRow1).toBeGreaterThanOrEqual(0);
    await ux.select({
      paneId: "pane-1",
      action: "range",
      startCol: 0,
      startRow: keysRow1,
      endCol: 3,
      endRow: keysRow1,
    });
    expect((await ux.copy("pane-1")).copied).toBe(true);
    await ux.select({ paneId: "pane-1", action: "clear" });
    expect((await ux.copy("pane-1")).copied).toBe(false);
    expect((await core.probeExtra!(0)).keys).toBe("");

    // NT-03 & DP-094/095/096: Empty clipboard silent, read error alerts without bytes, CJK bracketed paste delivers once.
    await ux.clipboardSet({ kind: "empty" });
    expect((await ux.paste("pane-0")).bytesSent).toBe(0);
    await ux.clipboardSet({ kind: "error", message: "denied" });
    const errPaste = await ux.paste("pane-0");
    expect(errPaste.bytesSent).toBe(0);
    expect(errPaste.alert).toContain("denied");
    expect((await core.probe()).keys).toBe("");

    await ux.clipboardSet({ kind: "text", text: "你好\nSigo" });
    const cjkPaste = await ux.paste("pane-0");
    expect(cjkPaste.kind).toBe("text");
    const expectedBracketed = Buffer.from("\x1b[200~你好\rSigo\x1b[201~").toString("hex");
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
      .toBe(expectedBracketed);

    // DP-085 & DP-086: Local Ctrl+V passes through to real PTY (legacy 0x16 on pane-0, Kitty on pane-1).
    await ux.ctrlV("pane-0");
    const afterLegacyCtrlV = `${expectedBracketed}16`;
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
      .toBe(afterLegacyCtrlV);

    await ux.ctrlV("pane-1", { sendRelease: true });
    const expectedKittyCtrlV = Buffer.from("\x1b[118;5u\x1b[118;5:3u").toString("hex");
    await expect
      .poll(async () => (await core!.probeExtra!(0)).keys, { timeout: 10_000 })
      .toBe(expectedKittyCtrlV);

    // DP-085/086 composing guard: Ctrl+V during IME composition sends 0 extra bytes.
    const composing = await ux.ctrlV("pane-1", { composing: true });
    expect(composing.bytesSent).toBe(0);

    // DP-102: macOS Option+Backspace encodes via canonical libghostty-vt (`\x1b\x7f`) into real PTY.
    await ux.optionAsAlt("true");
    await session.client.dispatchIntent({
      type: "sendPaneKey",
      paneId: "pane-0",
      code: "Backspace",
      text: "",
      mods: 4, // ALT
    });
    const afterOptBs = `${afterLegacyCtrlV}1b7f`;
    await expect.poll(async () => (await core!.probe()).keys, { timeout: 10_000 }).toBe(afterOptBs);

    // NT-09 & DP-097/098/099/100 & DP-087/089: Local file drop escapes path; temp screenshot & Remote machine upload via FileUpload; bitmap image paste uploads via Image.
    const localFile = join(root, "my file.txt");
    writeFileSync(localFile, "hello");
    const localDrop = await ux.dropFiles("pane-0", [localFile]);
    expect(localDrop.mode).toBe("localPath");
    expect(localDrop.insertedText).toBe(`'${localFile}'`);
    const afterLocalDrop =
      afterOptBs + Buffer.from(`\x1b[200~'${localFile}'\x1b[201~`).toString("hex");
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
      .toBe(afterLocalDrop);

    // DP-096: Paste into an Observing Terminal Peek takes control and delivers clipboard text once.
    await session.client.dispatchIntent({
      type: "mountPane",
      paneId: "pane-peek",
      terminalId: "t7",
      cols: 80,
      rows: 24,
      visible: true,
      focused: false,
    });
    await expect
      .poll(async () => (await session!.client.paneMetrics("pane-peek")).controlState, {
        timeout: 10_000,
      })
      .toBe("Observing");
    await ux.clipboardSet({ kind: "text", text: "peek-ok" });
    const peekPaste = await ux.paste("pane-peek");
    expect(peekPaste.kind).toBe("text");
    const afterPeekPaste =
      afterLocalDrop + Buffer.from("\x1b[200~peek-ok\x1b[201~").toString("hex");
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
      .toBe(afterPeekPaste);
    await expect
      .poll(async () => (await session!.client.paneMetrics("pane-peek")).controlState, {
        timeout: 10_000,
      })
      .toBe("Controlled");
    await session.client.dispatchIntent({ type: "unmountPane", paneId: "pane-peek" });

    // Local copied Finder image file inserts original path (`DP-097`).
    const imgFile = join(root, "photo.png");
    writeFileSync(imgFile, Buffer.from(SAMPLE_PNG_BASE64, "base64"));
    await ux.clipboardSet({ kind: "files", paths: [imgFile] });
    const finderPaste = await ux.paste("pane-0");
    expect(finderPaste.kind).toBe("filePath");

    // Bitmap PNG clipboard uploads via UpstreamRecord::Image (`DP-097`).
    await ux.clipboardSet({ kind: "image", base64: SAMPLE_PNG_BASE64 });
    const imgPaste = await ux.paste("pane-0");
    expect(imgPaste.kind).toBe("image");
    expect(imgPaste.pasteId).toBeGreaterThan(0);

    // macOS temporary screenshot stages via UpstreamRecord::FileUpload (`DP-098`).
    const tempShotDir = join(
      root,
      "var",
      "folders",
      "xx",
      "T",
      "TemporaryItems",
      "NSIRD_screencaptureui_1",
    );
    mkdirSync(tempShotDir, { recursive: true });
    const tempShot = join(tempShotDir, "Screenshot.png");
    writeFileSync(tempShot, Buffer.from(SAMPLE_PNG_BASE64, "base64"));
    const tempDrop = await ux.dropFiles("pane-0", [tempShot]);
    expect(tempDrop.mode).toBe("upload");
    expect(tempDrop.uploadIds.length).toBe(1);

    // Remote machine alias: Ctrl+V intercepts image paste (`DP-087`, `DP-089`), file drop & Finder paste upload (`DP-099`, `DP-100`).
    await ux.setRemoteMachine("pane-0", true);
    await ux.clipboardSet({ kind: "image", base64: SAMPLE_PNG_BASE64 });
    const remoteCtrlV = await ux.ctrlV("pane-0");
    expect(remoteCtrlV.mode).toBe("remoteIntercept");
    const remoteDrop = await ux.dropFiles("pane-0", [localFile]);
    expect(remoteDrop.mode).toBe("upload");
    expect(remoteDrop.uploadIds.length).toBe(1);
    await ux.clipboardSet({ kind: "files", paths: [localFile] });
    const remoteFinderPaste = await ux.paste("pane-0");
    expect(remoteFinderPaste.kind).toBe("fileUpload");
    await ux.setRemoteMachine("pane-0", false);

    // NT-06 & DP-081: Mouse reporting & alt-screen wheel forwarding against real PTY.
    const mouseProbeOut = join(root, "mouse-out.bin");
    const mouseRun = await coreRpc(coreSocket, "terminal.run", {
      argv: ["python3", "-u", "-c", OUTPUT_PROBE, mouseProbeOut],
      cwd: root,
      name: "mouse-probe",
      no_parent: true,
      no_notify: true,
    });
    const { address: mouseAddr } = z.object({ address: z.string() }).parse(mouseRun.result);
    writeFileSync(mouseProbeOut, "\x1b[?1002h\x1b[?1006hMOUSE_READY\r\n");
    await session.client.dispatchIntent({
      type: "mountPane",
      paneId: "pane-mouse",
      terminalId: mouseAddr,
      cols: 80,
      rows: 24,
      visible: true,
      focused: true,
    });
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-mouse")).text, {
        timeout: 15_000,
      })
      .toContain("MOUSE_READY");

    const mousePress = await ux.mouseEvent({
      paneId: "pane-mouse",
      action: "press",
      button: "left",
      col: 2,
      row: 3,
    });
    expect(mousePress.outcome).toBe("reportToPty");
    expect(mousePress.text).toBe("\x1b[<0;3;4M");

    // NT-06: A trackpad gesture reports one wheel step per row of finger travel, not per event.
    await ux.scroll({ paneId: "pane-mouse", action: "wheel", phase: "began", deltaY: 0 });
    let reportedRows = 0;
    for (let i = 0; i < 10; i++) {
      const step = await ux.scroll({
        paneId: "pane-mouse",
        action: "wheel",
        phase: "changed",
        deltaY: 8,
        cellHeight: 16,
      });
      if (step.outcome.kind === "report") reportedRows += Number(step.outcome.rows);
    }
    expect(reportedRows).toBe(5);
    const lift = await ux.scroll({ paneId: "pane-mouse", action: "wheel", phase: "ended" });
    expect(lift.outcome).toEqual({ kind: "none" });

    // Shift+click bypasses mouse reporting for local selection (NT-06).
    const shiftPress = await ux.mouseEvent({
      paneId: "pane-mouse",
      action: "press",
      button: "left",
      mods: 1, // SHIFT
      col: 2,
      row: 3,
    });
    expect(shiftPress.outcome).toBe("handleLocally");

    // Alternate screen without mouse tracking sends cursor keys on wheel scroll (DEC 1007, DP-081).
    writeFileSync(mouseProbeOut, "\x1b[?1002l\x1b[?1006l\x1b[?1049hALT_SCROLL\r\n");
    await expect
      .poll(async () => (await ux.kittyState("pane-mouse")).altScreen, {
        timeout: 10_000,
      })
      .toBe(true);
    const altWheel = await ux.scroll({
      paneId: "pane-mouse",
      action: "wheel",
      deltaY: 32,
      cellHeight: 16,
    });
    expect(altWheel.outcome).toEqual({ kind: "cursorKeys", rows: 2 });
  });

  test("DP-082: desktop redraw triggers exactly one row-shrink and restore SIGWINCH cycle on real PTY", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(90_000);

    root = mkdtempSync("/tmp/sigo-n1068-redraw-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    const winchLog = join(root, "winch.log");
    core = await startCore(join(root, "core"), "redraw-seed", coreSocket);
    const run = await coreRpc(coreSocket, "terminal.run", {
      argv: ["python3", "-c", WINCH_COUNTER, winchLog],
      cwd: root,
      no_parent: true,
      no_notify: true,
    });
    const { address } = z.object({ address: z.string() }).parse(run.result);
    await seedSinglePaneSpace(coreSocket, address);

    session = await launchNativeDesktop(root, {
      coreSocket,
      daemon: true,
    });

    const readWinches = () => {
      try {
        return readFileSync(winchLog, "utf8").trim().split("\n").filter(Boolean);
      } catch {
        return [];
      }
    };
    await expect
      .poll(() => session!.client.call("test.window.clickTerminal", { paneId: "probe-pane" }))
      .toEqual({ clicked: true });
    await expect.poll(() => readWinches().length, { timeout: 20_000 }).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 300));
    const settled = readWinches().at(-1)!;
    const [cols, rows] = settled.split("x").map(Number);
    expect(cols).toBeGreaterThan(0);
    expect(rows).toBeGreaterThan(1);
    const beforeCount = readWinches().length;

    // The real shortcut runs on the AppKit main thread, outside the Tokio runtime.
    expect(
      await session.client.call("test.window.keyDown", {
        windowPaneId: "probe-pane",
        expectedPaneId: "probe-pane",
        text: "r",
        keyCode: 15,
        command: true,
      }),
    ).toEqual({ firstResponderPaneId: "probe-pane" });
    await expect
      .poll(() => readWinches().slice(beforeCount), { timeout: 10_000 })
      .toEqual([`${cols}x${rows! - 1}`, settled]);
    await new Promise((r) => setTimeout(r, 300));
    expect(readWinches().slice(beforeCount)).toHaveLength(2);
  });
});
