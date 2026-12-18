import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Native NSH Desktop IME & async CJK/emoji glyph cache E2E verification (SIGO-1052, ADR-0087).
// Drives the packaged automation `.app` against real isolated `herdr-core` + Rust Host daemon to
// verify:
// 1. Off-render-thread CoreText async glyph cache + background CJK prewarm with <= 1 placeholder
//    frame and zero cached placeholders under a CJK + rare CJK + color emoji flood.
// 2. Dedicated child `NSView` `NSTextInputClient` preedit rendering at VT cursor, candidate window
//    screen rect (`firstRectForCharacterRange`) matching the VT cursor, Escape preedit cancel
//    without leaking to PTY, and single-commit UTF-8 delivery in both PTY probe and real `vim`.

const hc = process.env.SIGO_TEST_HC;

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

function utf8Hex(text: string): string {
  return Buffer.from(text, "utf8").toString("hex");
}

test.describe("native NSH desktop terminal IME & async CJK glyph cache @desktop-native", () => {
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

  test("renders CJK and color emoji flood via off-thread CoreText cache with <= 1 placeholder frame", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1052-cjk-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "nsh-cjk", coreSocket);
    await seedSinglePaneSpace(coreSocket, "t7");

    session = await launchNativeDesktop(root, {
      coreSocket,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_MANAGE_HOST_DAEMON: "1",
      },
    });

    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    await expect
      .poll(async () => (await session!.client.paneMetrics("pane-0")).renderCount, {
        timeout: 15_000,
      })
      .toBeGreaterThan(0);

    // Create a local terminal that floods common CJK, uncommon CJK, Kana/Hangul, and color emojis.
    const cjkFloodCmd = [
      "printf 'CJK_START\\n'",
      "for i in 1 2 3 4 5 6; do",
      "  printf '第%d行：中文终端渲染测试 こんにちは 안녕하세요 龘靐齉 🚀🔥🎉😀\\n' \"$i\"",
      "done",
      "printf 'CJK_FLOOD_DONE\\n'",
      "sleep 30",
    ].join("; ");

    await session.client.dispatchIntent({
      type: "createLocalTerminal",
      command: cjkFloodCmd,
      name: "cjk-flood",
    });

    await expect
      .poll(async () => (await session!.client.snapshot()).panes.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(2);
    const floodPane = (await session.client.snapshot()).panes.at(-1);
    expect(floodPane).toBeDefined();
    const floodPaneId = floodPane!.paneId;

    await expect
      .poll(async () => (await session!.client.paneGridText(floodPaneId)).text, {
        timeout: 15_000,
      })
      .toContain("CJK_FLOOD_DONE");

    // Wait for off-thread CoreText rasterizer and background CJK prewarm progress.
    await expect
      .poll(
        async () => {
          const stats = await session!.client.glyphCacheStats();
          return stats.cachedEntries > 0 && stats.hits > 0 && stats.prewarmDone > 0;
        },
        { timeout: 15_000 },
      )
      .toBe(true);

    const stats = await session.client.glyphCacheStats();
    console.log("SIGO-1052 CJK/emoji glyph cache stats:", JSON.stringify(stats));
    expect(stats.prewarmDone).toBeGreaterThan(0);
    expect(stats.cachedEntries).toBeGreaterThan(0);
    expect(stats.hits).toBeGreaterThan(0);
    // Any cache miss draws a placeholder for at most 1 frame and is never cached in the atlas.
    expect(stats.placeholderFramesMax).toBeLessThanOrEqual(1);
  });

  test("delivers single-commit IME preedit with VT cursor candidate rect in PTY probe and real vim", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1052-ime-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "nsh-ime", coreSocket);
    await seedSinglePaneSpace(coreSocket, "t7");

    session = await launchNativeDesktop(root, {
      coreSocket,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_MANAGE_HOST_DAEMON: "1",
      },
    });

    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text, { timeout: 20_000 })
      .toContain("KEYS[]");
    await expect
      .poll(async () => (await session!.client.paneMetrics("pane-0")).renderCount, {
        timeout: 15_000,
      })
      .toBeGreaterThan(0);

    // 1. Set Pinyin marked text ("ni hao") with clause selection [0, 2]:
    //    preedit renders on the pane while PTY receives 0 bytes.
    const rendersBefore = (await session.client.paneMetrics("pane-0")).renderCount;
    const marked = await session.client.paneIme("pane-0", {
      action: "setMarkedText",
      text: "ni hao",
      selection_location: 0,
      selection_length: 2,
    });
    expect(marked.hasMarkedText).toBe(true);
    expect(marked.markedRange).toEqual([0, 6]);
    expect(marked.selectedRange).toEqual([0, 2]);
    expect(marked.preeditText).toBe("ni hao");
    await expect
      .poll(async () => (await session!.client.paneMetrics("pane-0")).renderCount, {
        timeout: 10_000,
      })
      .toBeGreaterThan(rendersBefore);
    expect((await core.probe()).keys).toBe("");

    // 2. Verify `firstRectForCharacterRange` aligns with the VT cursor in both local and screen coordinates.
    const rect0 = await session.client.paneIme("pane-0", {
      action: "firstRect",
      location: 0,
      length: 2,
    });
    const rect3 = await session.client.paneIme("pane-0", {
      action: "firstRect",
      location: 3,
      length: 3,
    });
    expect(rect0.actualRange).toEqual([0, 2]);
    expect(rect0.firstRectLocal.x).toBeCloseTo(rect0.cursorCol * rect0.cellWidthPt, 1);
    expect(rect0.firstRectLocal.y).toBeCloseTo(rect0.cursorRow * rect0.cellHeightPt, 1);
    expect(rect0.firstRectScreen.width).toBeCloseTo(rect0.cellWidthPt, 1);
    expect(rect0.firstRectScreen.height).toBeCloseTo(rect0.cellHeightPt, 1);
    if (rect0.windowFrame) {
      expect(rect0.firstRectScreen.x).toBeGreaterThanOrEqual(rect0.windowFrame.x - 1);
      expect(rect0.firstRectScreen.x).toBeLessThanOrEqual(
        rect0.windowFrame.x + rect0.windowFrame.width + 1,
      );
      expect(rect0.firstRectScreen.y).toBeGreaterThanOrEqual(rect0.windowFrame.y - 1);
      expect(rect0.firstRectScreen.y).toBeLessThanOrEqual(
        rect0.windowFrame.y + rect0.windowFrame.height + 1,
      );
    }
    // Character offset 3 moves the candidate rect right by 3 cells (or wraps to next row).
    const sameRow = rect3.firstRectLocal.y === rect0.firstRectLocal.y;
    if (sameRow) {
      expect(rect3.firstRectScreen.x - rect0.firstRectScreen.x).toBeCloseTo(
        3 * rect0.cellWidthPt,
        1,
      );
    } else {
      expect(rect3.firstRectLocal.y).toBeGreaterThan(rect0.firstRectLocal.y);
    }

    // 3. Escape while composing cancels marked text without leaking ESC to the PTY.
    const canceled = await session.client.paneIme("pane-0", { action: "cancelPreeditKey" });
    expect(canceled.hasMarkedText).toBe(false);
    expect(canceled.markedRange).toBeNull();
    expect(canceled.preeditText).toBe("");
    await new Promise((r) => setTimeout(r, 150));
    expect((await core.probe()).keys).toBe("");

    // 4. Full Pinyin/WeType commit (`unmarkText` -> `insertText` with CJK payload -> stray `insertNewline:`):
    //    delivers exact UTF-8 bytes ONCE with zero duplicate commit and zero stray `\r`.
    await session.client.paneIme("pane-0", {
      action: "setMarkedText",
      text: "nihaoshijie",
      selection_location: 11,
      selection_length: 0,
    });
    const committed = await session.client.paneIme("pane-0", {
      action: "commitWithStrayCommand",
      text: "你好世界",
      unmark_first: true,
    });
    expect(committed.hasMarkedText).toBe(false);
    expect(committed.preeditText).toBe("");

    const expectedHex = utf8Hex("你好世界");
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
      .toBe(expectedHex);
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text, { timeout: 10_000 })
      .toContain(`KEYS[${expectedHex}]`);

    // 5. Real `vim` single-commit verification writing UTF-8 CJK text to disk.
    const vimOutFile = join(root, "vim-ime-out.txt");
    await session.client.dispatchIntent({
      type: "createLocalTerminal",
      command: `vim -Nu NONE -n ${vimOutFile}; printf 'VIM_DONE\\n'; sleep 10`,
      name: "vim-ime",
    });
    await expect
      .poll(async () => (await session!.client.snapshot()).panes.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(2);
    const vimPaneId = (await session.client.snapshot()).panes.at(-1)!.paneId;

    await expect
      .poll(async () => (await session!.client.paneMetrics(vimPaneId)).renderCount, {
        timeout: 15_000,
      })
      .toBeGreaterThan(0);
    await expect
      .poll(async () => (await session!.client.paneGridText(vimPaneId)).text, { timeout: 15_000 })
      .toContain("~");

    // Enter vim insert mode, compose marked text, commit once with WeType stray-Return guard, save & quit.
    await session.client.dispatchIntent({ type: "sendPaneInput", paneId: vimPaneId, text: "i" });
    await new Promise((r) => setTimeout(r, 150));

    const vimMarked = await session.client.paneIme(vimPaneId, {
      action: "setMarkedText",
      text: "zhongwenshuru",
      selection_location: 13,
      selection_length: 0,
    });
    expect(vimMarked.hasMarkedText).toBe(true);

    const vimCommit = await session.client.paneIme(vimPaneId, {
      action: "commitWithStrayCommand",
      text: "中文输入测试",
      unmark_first: true,
    });
    expect(vimCommit.hasMarkedText).toBe(false);

    await new Promise((r) => setTimeout(r, 150));
    await session.client.dispatchIntent({
      type: "sendPaneInput",
      paneId: vimPaneId,
      text: "\x1b:wq\r",
    });

    await expect
      .poll(async () => (await session!.client.paneGridText(vimPaneId)).text, { timeout: 15_000 })
      .toContain("VIM_DONE");

    const diskContent = readFileSync(vimOutFile, "utf8");
    expect(diskContent).toBe("中文输入测试\n");
  });
});
