import { expect, test } from "vitest";

import {
  paneNavigationTarget,
  tabNavigationTarget,
  type VisiblePane,
} from "./workspace-navigation.ts";

test("标签按当前 Space 循环，直达第八项和实际最后一项", () => {
  const tabs = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
  expect(tabNavigationTarget(tabs, "a", "previous-tab")).toBe("j");
  expect(tabNavigationTarget(tabs, "j", "next-tab")).toBe("a");
  expect(tabNavigationTarget(tabs, "a", "select-tab-8")).toBe("h");
  expect(tabNavigationTarget(tabs, "a", "select-last-tab")).toBe("j");
  expect(tabNavigationTarget(tabs, "j", "select-last-tab")).toBeUndefined();
  expect(tabNavigationTarget(["a", "b"], "a", "select-tab-3")).toBeUndefined();
  expect(tabNavigationTarget(["a"], "a", "next-tab")).toBeUndefined();
});

function pane(id: string, left: number, top: number, right: number, bottom: number): VisiblePane {
  return { id, bounds: { left, top, right, bottom } };
}

test("窗格按布局树循环，几何邻居按实际位置，等距时取第一个", () => {
  const panes = [
    pane("左", 0, 0, 100, 200),
    pane("右上", 110, 0, 200, 75),
    pane("右下", 110, 85, 200, 200),
    pane("更右", 210, 0, 300, 200),
  ];
  expect(paneNavigationTarget(panes, "左", "focus-pane-right")).toBe("右上");
  expect(paneNavigationTarget(panes, "右下", "focus-pane-up")).toBe("右上");
  expect(paneNavigationTarget(panes, "右上", "focus-pane-left")).toBe("左");
  expect(paneNavigationTarget(panes, "左", "focus-pane-up")).toBeUndefined();
  expect(paneNavigationTarget(panes, "更右", "focus-pane-right")).toBeUndefined();
  expect(paneNavigationTarget(panes, "左", "previous-pane")).toBe("更右");
  expect(paneNavigationTarget(panes, "更右", "next-pane")).toBe("左");
  expect(paneNavigationTarget(panes.slice(0, 1), "左", "next-pane")).toBeUndefined();
});
