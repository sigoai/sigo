import { describe, expect, test } from "vitest";

import { splitLayout } from "./split-layout.ts";

// Breakpoint 960 = min sidebar width 320 + 80 columns * 8pt (cell width measured on iPad simulator at default font size; see SIGO-95 ticket comments).
// Expected values use known iPad window point widths: 11-inch 834 x 1194, 13-inch 1032 x 1376.

describe("iPad 双栏断点", () => {
  test("11 英寸竖屏全屏（834）和两窗并排都太窄，退回底部标签", () => {
    expect(splitLayout(834)).toEqual({ split: false });
    expect(splitLayout(597)).toEqual({ split: false });
    expect(splitLayout(959)).toEqual({ split: false });
  });

  test("13 英寸竖屏全屏（1032）起双栏，侧栏不窄于 320", () => {
    expect(splitLayout(960)).toEqual({ split: true, sidebarWidth: 320 });
    expect(splitLayout(1032)).toEqual({ split: true, sidebarWidth: 320 });
  });

  test("画板宽 1180 时侧栏 340，再宽也不超过 360", () => {
    expect(splitLayout(1180)).toEqual({ split: true, sidebarWidth: 340 });
    expect(splitLayout(1376)).toEqual({ split: true, sidebarWidth: 360 });
  });
});
