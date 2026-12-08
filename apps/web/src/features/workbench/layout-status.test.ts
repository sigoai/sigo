import { expect, test } from "vitest";

import { layoutReadable, showsLayoutError } from "./layout-status.ts";

// SIGO-195 review A4/A5: disconnected machine targets no longer stack "unable to read layout", nor attach layout push and polling.

test("只有电脑在线且机器在线时才挂布局推送和轮询", () => {
  expect(layoutReadable("online", undefined)).toBe(true);
  expect(layoutReadable("online", { state: "connected" })).toBe(true);
  expect(layoutReadable("online", { state: "disconnected" })).toBe(false);
  expect(layoutReadable("offline", undefined)).toBe(false);
  expect(layoutReadable("approval", undefined)).toBe(false);
});

test("断线机器只显示连接中断，不叠读不到布局；本机 core 照常显示布局错误", () => {
  expect(showsLayoutError({ isError: true, coreLost: false, machine: undefined })).toBe(true);
  expect(
    showsLayoutError({ isError: true, coreLost: false, machine: { state: "connected" } }),
  ).toBe(true);
  expect(
    showsLayoutError({ isError: true, coreLost: false, machine: { state: "disconnected" } }),
  ).toBe(false);
  // Local core disconnect already has a workbench banner; do not repeat the layout bar.
  expect(showsLayoutError({ isError: true, coreLost: true, machine: undefined })).toBe(false);
});
