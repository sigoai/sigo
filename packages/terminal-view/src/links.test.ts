import { afterEach, describe, expect, test, vi } from "vitest";

import { mountForTest, nextFrame } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";
import { canvasOf, cellPoint, click, mouseAt, textareaOf } from "./testing/pointer.ts";
import type { TerminalFileAction } from "./view-api.ts";

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
  vi.restoreAllMocks();
});

async function mountWith(text: string | string[]) {
  mounted = await mountForTest({ cols: 40, rows: 4 });
  for (const chunk of Array.isArray(text) ? text : [text]) await mounted.write(chunk);
  await nextFrame();
  return mounted;
}

/** Whether this cell is within the hovered link in the renderer overlay (underline is drawn by the renderer). */
function hasUnderline(m: Mounted, col: number, row: number) {
  const link = m.renderer.layer?.link;
  return !!link && link.row === row && col >= link.startCol && col <= link.endCol;
}

async function hover(m: Mounted, col: number, row: number) {
  mouseAt(canvasOf(m), "mousemove", cellPoint(m, col, row));
  await nextFrame();
}

/** Run with a specific platform: Cmd / Ctrl semantics vary by platform. */
function stubPlatform(platform: string) {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
}

function spyOpen() {
  return vi.spyOn(window, "open").mockReturnValue(null);
}

describe("普通 URL", () => {
  test("悬停时整段 URL 画下划线、指针变手形；移开后消失", async () => {
    const m = await mountWith("go https://example.com/a, ok");
    expect(hasUnderline(m, 5, 0)).toBe(false);

    await hover(m, 10, 0);
    expect(hasUnderline(m, 3, 0)).toBe(true);
    expect(hasUnderline(m, 23, 0)).toBe(true);
    expect(hasUnderline(m, 1, 0)).toBe(false);
    // Trailing comma is not part of the URL.
    expect(hasUnderline(m, 24, 0)).toBe(false);
    expect(m.host.querySelector<HTMLElement>("[data-terminal-view]")?.style.cursor).toBe("pointer");

    await hover(m, 1, 0);
    expect(hasUnderline(m, 10, 0)).toBe(false);
    expect(m.host.querySelector<HTMLElement>("[data-terminal-view]")?.style.cursor).toBe("");
  });

  test("⌘ / Ctrl + 点击按原方式在新窗口打开，普通点击不打开（非 macOS）", async () => {
    stubPlatform("Linux x86_64");
    const m = await mountWith("go https://example.com/a ok");
    const open = spyOpen();

    click(m, 10, 0);
    expect(open).not.toHaveBeenCalled();
    click(m, 10, 0, { metaKey: true });
    click(m, 10, 0, { ctrlKey: true });

    expect(open.mock.calls).toEqual([
      ["https://example.com/a", "_blank", "noopener,noreferrer"],
      ["https://example.com/a", "_blank", "noopener,noreferrer"],
    ]);
    expect(m.view.getSelection()).toBe("");
  });

  test("macOS 上 ⌘ + 点击打开；Ctrl + 左键是右键菜单，不打开链接也不起选区", async () => {
    stubPlatform("MacIntel");
    const m = await mountWith("go https://example.com/a ok");
    const open = spyOpen();

    click(m, 10, 0, { ctrlKey: true });
    expect(open).not.toHaveBeenCalled();
    // Same as right-click: move the single textarea under the cursor so the browser's native context menu offers Copy / Paste.
    const point = cellPoint(m, 10, 0);
    expect(document.elementFromPoint(point.x, point.y)).toBe(textareaOf(m));
    expect(m.view.getSelection()).toBe("");

    click(m, 10, 0, { metaKey: true });
    expect(open.mock.calls).toEqual([["https://example.com/a", "_blank", "noopener,noreferrer"]]);
  });
});

// OSC 8 hyperlinks (SIGO-193): the screen SAB row appendix carries link targets, and the view identifies the full link span by hyperlink_id.
describe("OSC 8 超链接", () => {
  const link = (uri: string, text: string) => `\x1b]8;;${uri}\x1b\\${text}\x1b]8;;\x1b\\`;

  test("悬停时整段链接文字画下划线，⌘ / Ctrl + 点击打开链接目标（不是文字）", async () => {
    stubPlatform("Linux x86_64");
    const m = await mountWith(`see ${link("https://example.com/docs", "the docs")} now`);
    const open = spyOpen();

    await hover(m, 6, 0);
    expect(hasUnderline(m, 4, 0)).toBe(true);
    expect(hasUnderline(m, 11, 0)).toBe(true);
    expect(hasUnderline(m, 3, 0)).toBe(false);
    expect(hasUnderline(m, 12, 0)).toBe(false);

    click(m, 6, 0);
    expect(open).not.toHaveBeenCalled();
    click(m, 6, 0, { ctrlKey: true });
    expect(open.mock.calls).toEqual([
      ["https://example.com/docs", "_blank", "noopener,noreferrer"],
    ]);
  });

  test("不可打开的协议（javascript:、file:）不当链接", async () => {
    stubPlatform("Linux x86_64");
    const m = await mountWith(
      `${link("javascript:alert(1)", "evil")} ${link("file:///etc/passwd", "file")}`,
    );
    const open = spyOpen();
    await hover(m, 1, 0);
    expect(m.renderer.layer?.link ?? null).toBeNull();
    click(m, 1, 0, { ctrlKey: true });
    click(m, 6, 0, { ctrlKey: true });
    expect(open).not.toHaveBeenCalled();
  });

  test("滚进回看历史的 OSC 8 链接仍可打开", async () => {
    stubPlatform("Linux x86_64");
    const m = await mountWith(link("https://old.example/b", "old") + "\r\nx".repeat(6));
    const open = spyOpen();
    m.view.scrollTo(3);
    await nextFrame();
    click(m, 1, 0, { ctrlKey: true });
    expect(open.mock.calls.map(([url]) => url)).toEqual(["https://old.example/b"]);
  });
});

describe("回看历史里的 URL", () => {
  test("URL 滚进回看历史后仍可打开", async () => {
    const m = await mountWith("https://old.example/a" + "\r\nx".repeat(6));
    const open = spyOpen();
    m.view.scrollTo(3);
    await nextFrame();
    // 6 lines of new output push row 0 into scrollback (3 history rows); scrolling back 3 rows brings it to viewport row 0.
    click(m, 1, 0, { metaKey: true });
    expect(open.mock.calls.map(([url]) => url)).toEqual(["https://old.example/a"]);
  });
});

test("File hover underlines a verified span and discards a prior target's delayed result", async () => {
  stubPlatform("MacIntel");
  let settleOlder: (allowed: boolean) => void = () => undefined;
  let settleCurrent: (allowed: boolean) => void = () => undefined;
  const older = new Promise<boolean>((resolve) => {
    settleOlder = resolve;
  });
  const current = new Promise<boolean>((resolve) => {
    settleCurrent = resolve;
  });
  mounted = await mountForTest({
    cols: 40,
    rows: 4,
    initial: "/tmp/old /tmp/new",
    fileLinks: (_, link) => (link.target.value === "/tmp/old" ? older : current),
  });
  const m = mounted;
  mouseAt(canvasOf(m), "mousemove", cellPoint(m, 4, 0), { metaKey: true });
  mouseAt(canvasOf(m), "mousemove", cellPoint(m, 12, 0), { metaKey: true });

  settleOlder(true);
  await nextFrame();
  expect(m.renderer.layer?.link).toBeNull();

  settleCurrent(true);
  await nextFrame();
  expect(hasUnderline(m, 8, 0)).toBe(false);
  expect(hasUnderline(m, 9, 0)).toBe(true);
  expect(hasUnderline(m, 16, 0)).toBe(true);
  expect(hasUnderline(m, 17, 0)).toBe(false);
});

test("Cmd-click opens the whole spaced path without opening a prefix", async () => {
  stubPlatform("MacIntel");
  const path = "/tmp/My  Folder/file";
  const fileLinks = vi.fn(async () => true);
  mounted = await mountForTest({ cols: 40, initial: `open ${path}`, fileLinks });

  click(mounted, 8, 0, { metaKey: true });
  expect(fileLinks).toHaveBeenCalledWith(
    "open",
    expect.objectContaining({
      target: { kind: "path", value: path },
    }),
    expect.any(AbortSignal),
  );
  click(mounted, 15, 0, { metaKey: true });
  expect(fileLinks).toHaveBeenCalledTimes(2);
  expect(fileLinks.mock.calls).toEqual([
    [
      "open",
      expect.objectContaining({ target: { kind: "path", value: path } }),
      expect.any(AbortSignal),
    ],
    [
      "open",
      expect.objectContaining({ target: { kind: "path", value: path } }),
      expect.any(AbortSignal),
    ],
  ]);
});

test.each(["/tmp/report (copy).txt", "/tmp/report(copy).txt", "/tmp/report[2].txt"])(
  "Cmd-click opens the exact punctuated filename %s",
  async (path) => {
    stubPlatform("MacIntel");
    const fileLinks = vi.fn(async () => true);
    mounted = await mountForTest({ cols: 60, initial: path, fileLinks });

    click(mounted, 5, 0, { metaKey: true });
    expect(fileLinks.mock.calls).toEqual([
      [
        "open",
        expect.objectContaining({ target: { kind: "path", value: path } }),
        expect.any(AbortSignal),
      ],
    ]);
  },
);

test.each([
  '"./My /tmp/wrong.txt"',
  '"artifacts /tmp/wrong.txt"',
  String.raw`"./My \" /tmp/wrong.txt"`,
  '/tmp/first "./My /tmp/wrong.txt"',
  "https://example.test/?arg=[/tmp/wrong.txt]",
  "https://example.test/设计=/tmp/wrong.txt",
  "custom://remote.test/?key=/tmp/wrong.txt",
])("Cmd-click does not open the local-looking substring of %s", async (initial) => {
  stubPlatform("MacIntel");
  spyOpen();
  const fileLinks = vi.fn(async () => true);
  mounted = await mountForTest({ cols: 60, initial, fileLinks });

  // The target-looking substring ends at most two cells before the end of the line.
  click(mounted, initial.length - 4, 0, { metaKey: true });
  expect(fileLinks).not.toHaveBeenCalled();
});

test("A held or dragged Cmd press does not open a file", async () => {
  stubPlatform("MacIntel");
  const fileLinks = vi.fn(async () => true);
  mounted = await mountForTest({ cols: 40, initial: "/tmp/file", fileLinks });
  const canvas = canvasOf(mounted);
  const link = cellPoint(mounted, 4, 0);
  const outside = cellPoint(mounted, 15, 0);

  mouseAt(canvas, "mousedown", link, { metaKey: true });
  expect(fileLinks).not.toHaveBeenCalled();
  mouseAt(canvas, "mouseup", outside, { metaKey: true });
  expect(fileLinks).not.toHaveBeenCalled();

  mouseAt(canvas, "mousedown", link, { metaKey: true });
  mouseAt(canvas, "mousemove", outside, { metaKey: true, buttons: 1 });
  mouseAt(canvas, "mousemove", link, { metaKey: true, buttons: 1 });
  mouseAt(canvas, "mouseup", link, { metaKey: true });
  expect(fileLinks).not.toHaveBeenCalled();
});

test("Terminal output replaces a verified hover under a stationary pointer", async () => {
  stubPlatform("MacIntel");
  const fileLinks = vi.fn(async () => true);
  mounted = await mountForTest({ cols: 40, initial: "/tmp/file", fileLinks });
  const point = cellPoint(mounted, 4, 0);
  mouseAt(canvasOf(mounted), "mousemove", point, { metaKey: true });
  await nextFrame();
  expect(hasUnderline(mounted, 4, 0)).toBe(true);

  await mounted.write("\r\nUnrelated output");
  await nextFrame();
  expect(fileLinks).toHaveBeenCalledTimes(1);

  await mounted.write("\x1b[H\x1b[2KOverwritten");
  expect(hasUnderline(mounted, 4, 0)).toBe(false);
  expect(mounted.host.querySelector<HTMLElement>("[data-terminal-view]")?.style.cursor).toBe("");
});

test.each([
  ["/abs/file.ts:42", "/abs/file.ts", 42, undefined],
  ["/abs/file.ts:128:5", "/abs/file.ts", 128, 5],
  ["/abs/file.ts:128:5: error TS2322", "/abs/file.ts", 128, 5],
  ["(/abs/file.ts:14:9)", "/abs/file.ts", 14, 9],
  ['"/tmp/my file.ts:7"', "/tmp/my file.ts", 7, undefined],
])("Cmd-click extracts line/column suffix from %s", async (initial, expectedPath, line, column) => {
  stubPlatform("MacIntel");
  const fileLinks = vi.fn(async () => true);
  mounted = await mountForTest({ cols: 60, initial, fileLinks });

  click(mounted, 4, 0, { metaKey: true });
  expect(fileLinks.mock.calls).toEqual([
    [
      "open",
      expect.objectContaining({
        target: { kind: "path", value: expectedPath },
        line,
        ...(column !== undefined ? { column } : {}),
      }),
      expect.any(AbortSignal),
    ],
  ]);
});

test.each(["/tmp/foo:bar.txt", "/tmp/log:2026-01-01", "/tmp/zero:0"])(
  "Cmd-click preserves non-line colons in %s",
  async (path) => {
    stubPlatform("MacIntel");
    const fileLinks = vi.fn<TerminalFileAction>(async () => true);
    mounted = await mountForTest({ cols: 60, initial: path, fileLinks });

    click(mounted, 4, 0, { metaKey: true });
    expect(fileLinks).toHaveBeenCalledTimes(1);
    const call = fileLinks.mock.calls[0];
    expect(call?.[1].target).toEqual({ kind: "path", value: path });
    expect(call?.[1].line).toBeUndefined();
    expect(call?.[1].column).toBeUndefined();
  },
);

test("Moving hover to a second file aborts the prior check signal and never underlines the stale span", async () => {
  stubPlatform("MacIntel");
  const signals: AbortSignal[] = [];
  let settleFirst: (allowed: boolean) => void = () => undefined;
  let settleSecond: (allowed: boolean) => void = () => undefined;
  const first = new Promise<boolean>((resolve) => {
    settleFirst = resolve;
  });
  const second = new Promise<boolean>((resolve) => {
    settleSecond = resolve;
  });

  mounted = await mountForTest({
    cols: 40,
    rows: 4,
    initial: "/tmp/first.ts:10 /tmp/second.ts:20",
    fileLinks: (_action, link, signal) => {
      if (signal) signals.push(signal);
      return link.target.value === "/tmp/first.ts" ? first : second;
    },
  });
  const m = mounted;
  mouseAt(canvasOf(m), "mousemove", cellPoint(m, 4, 0), { metaKey: true });
  expect(signals).toHaveLength(1);
  expect(signals[0]?.aborted).toBe(false);

  mouseAt(canvasOf(m), "mousemove", cellPoint(m, 22, 0), { metaKey: true });
  expect(signals).toHaveLength(2);
  expect(signals[0]?.aborted).toBe(true);
  expect(signals[1]?.aborted).toBe(false);

  settleFirst(true);
  await nextFrame();
  expect(m.renderer.layer?.link).toBeNull();

  settleSecond(true);
  await nextFrame();
  expect(hasUnderline(m, 17, 0)).toBe(true);
  expect(hasUnderline(m, 4, 0)).toBe(false);
});

test("Non-macOS clients support Ctrl+hover and Ctrl+click for terminal file links", async () => {
  stubPlatform("Linux x86_64");
  const fileLinks = vi.fn(async () => true);
  mounted = await mountForTest({ cols: 40, initial: "/tmp/linux.ts:9", fileLinks });

  mouseAt(canvasOf(mounted), "mousemove", cellPoint(mounted, 4, 0), { ctrlKey: true });
  await nextFrame();
  expect(hasUnderline(mounted, 4, 0)).toBe(true);

  click(mounted, 4, 0, { ctrlKey: true });
  expect(fileLinks).toHaveBeenLastCalledWith(
    "open",
    expect.objectContaining({
      target: { kind: "path", value: "/tmp/linux.ts" },
      line: 9,
    }),
    expect.any(AbortSignal),
  );
});

test("Pointer leave and window blur do not abort an in-flight Cmd-click open, while dispose does", async () => {
  stubPlatform("MacIntel");
  let openSignal: AbortSignal | undefined;
  let resolveOpen: (allowed: boolean) => void = () => undefined;
  let openCompleted = false;

  const fileLinks: TerminalFileAction = (action, _link, signal) => {
    if (action === "open") {
      openSignal = signal;
      return new Promise<boolean>((resolve) => {
        resolveOpen = (allowed) => {
          openCompleted = !signal?.aborted && allowed;
          resolve(allowed);
        };
      });
    }
    return Promise.resolve(true);
  };

  mounted = await mountForTest({ cols: 40, initial: "/tmp/slow.ts:12", fileLinks });
  const root = mounted.host.querySelector<HTMLElement>("[data-terminal-view]");
  expect(root).not.toBeNull();

  click(mounted, 4, 0, { metaKey: true });
  expect(openSignal).toBeDefined();
  expect(openSignal?.aborted).toBe(false);

  // Moving the pointer out of the terminal or blurring the window must not cancel an already-clicked open.
  root?.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
  window.dispatchEvent(new Event("blur"));
  expect(openSignal?.aborted).toBe(false);

  resolveOpen(true);
  await nextFrame();
  expect(openCompleted).toBe(true);

  // Starting a second in-flight open and disposing the view must abort the open signal.
  click(mounted, 4, 0, { metaKey: true });
  expect(openSignal?.aborted).toBe(false);
  mounted.view.dispose();
  expect(openSignal?.aborted).toBe(true);
});

test("Cmd-click preserves rawValue for literal :digits filenames and omits it when no line suffix exists", async () => {
  stubPlatform("MacIntel");
  const fileLinks = vi.fn<TerminalFileAction>(async () => true);
  mounted = await mountForTest({
    cols: 60,
    initial: "/tmp/foo:12 /tmp/bar:12:5: err /tmp/plain.ts",
    fileLinks,
  });

  click(mounted, 4, 0, { metaKey: true });
  click(mounted, 16, 0, { metaKey: true });
  click(mounted, 35, 0, { metaKey: true });

  expect(fileLinks.mock.calls[0]?.[1]).toMatchObject({
    target: { kind: "path", value: "/tmp/foo" },
    rawValue: "/tmp/foo:12",
    line: 12,
  });
  expect(fileLinks.mock.calls[1]?.[1]).toMatchObject({
    target: { kind: "path", value: "/tmp/bar" },
    rawValue: "/tmp/bar:12:5",
    line: 12,
    column: 5,
  });
  expect(fileLinks.mock.calls[2]?.[1]).toMatchObject({
    target: { kind: "path", value: "/tmp/plain.ts" },
  });
  expect(fileLinks.mock.calls[2]?.[1].rawValue).toBeUndefined();
});

test("Cmd-hover and click resolve an absolute path immediately after a fullwidth colon", async () => {
  stubPlatform("MacIntel");
  const path = "/tmp/preview.png";
  const fileLinks = vi.fn<TerminalFileAction>(async (_, link) => link.target.value === path);
  mounted = await mountForTest({ cols: 40, initial: `设计图：${path}`, fileLinks });

  mouseAt(canvasOf(mounted), "mousemove", cellPoint(mounted, 10, 0), { metaKey: true });
  await nextFrame();
  expect.soft(hasUnderline(mounted, 10, 0)).toBe(true);

  click(mounted, 10, 0, { metaKey: true });
  expect(fileLinks).toHaveBeenCalledWith(
    "open",
    expect.objectContaining({ target: { kind: "path", value: path } }),
    expect.any(AbortSignal),
  );
});
