import { describe, expect, test } from "vitest";

import { PaneInsetsMemory, type PaneInsets } from "./pane-insets.ts";

// SIGO-296: background panes that have never been shown cannot measure viewport insets and borrow
// from other panes. Whether a bottom status bar (waiting for reply, exit code) is shown changes the
// inset by one bar's height; borrowing the wrong one presizes off by two rows and causes an immediate
// resize/reflow with an extra intermediate frame on first open.

const plain: PaneInsets = { left: 12, top: 44, right: 12, bottom: 12, originX: 8, originY: 8 };
const barred: PaneInsets = { ...plain, bottom: 44 };

describe("后台窗格的留边", () => {
  test("借同一种外观（同样的状态条）的窗格量到的，不借最近量到的那个", () => {
    const memory = new PaneInsetsMemory();
    memory.measured("attention", barred);
    memory.measured("", plain);
    expect(memory.insetsFor(undefined, "attention")).toEqual(barred);
    expect(memory.insetsFor(undefined, "")).toEqual(plain);
  });

  test("自己量过且外观没变用自己的；外观变了（藏着时出现了状态条）改借同外观的", () => {
    const memory = new PaneInsetsMemory();
    memory.measured("attention", barred);
    const own = { chrome: "", insets: { ...plain, left: 13 } };
    expect(memory.insetsFor(own, "")).toEqual(own.insets);
    expect(memory.insetsFor(own, "attention")).toEqual(barred);
  });

  test("还没有同外观的量到：退回任一量到的，没有量过时为 undefined", () => {
    const memory = new PaneInsetsMemory();
    expect(memory.insetsFor(undefined, "")).toBeUndefined();
    memory.measured("", plain);
    expect(memory.insetsFor(undefined, "exit")).toEqual(plain);
  });
});
