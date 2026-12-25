// @vitest-environment node
import { expect, test } from "vitest";

import { mountedTabs } from "./mounted-tabs.ts";

const tabs = (...terminals: number[]) =>
  terminals.map((count, index) => ({ tabId: `t${index}`, terminals: count }));

test("keeps the last eight single terminals behind the tab in front", () => {
  expect(mountedTabs(tabs(...Array.from({ length: 12 }, () => 1)))).toEqual(
    Array.from({ length: 9 }, (_, index) => `t${index}`),
  );
});

test("a split keeps or loses all its terminals, and older tabs do not jump the line", () => {
  expect(mountedTabs(tabs(1, 6, 3, 1))).toEqual(["t0", "t1"]);
});

test("the tab in front is mounted, however many panes it has", () => {
  expect(mountedTabs(tabs(14, 1))).toEqual(["t0"]);
  expect(mountedTabs(tabs(10, 2, 1))).toEqual(["t0", "t1"]);
  expect(mountedTabs([])).toEqual([]);
});

test("Scratch and a peek take the place of terminals behind, never of the tab in front", () => {
  expect(mountedTabs(tabs(6, 4, 1), 2)).toEqual(["t0", "t1"]);
  expect(mountedTabs(tabs(6, 4, 1), 1)).toEqual(["t0", "t1", "t2"]);
  expect(mountedTabs(tabs(12, 1), 2)).toEqual(["t0"]);
});
