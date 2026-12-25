import { expect, test } from "vitest";

import { computersPollingActive } from "./computers-activity.ts";

// SIGO-195 review A9: stop polling layouts every 5s once Spaces is collapsed on iPad.

test("宽窗口只有 Spaces 展开时才轮询；收起后停", () => {
  expect(
    computersPollingActive({
      foreground: true,
      split: true,
      computersOpen: true,
      tab: "computers",
      showHome: false,
    }),
  ).toBe(true);
  expect(
    computersPollingActive({
      foreground: true,
      split: true,
      computersOpen: false,
      tab: "computers",
      showHome: false,
    }),
  ).toBe(false);
});

test("窄窗口仍以 Spaces 标签是否盖住终端为准，App 后台总是停", () => {
  expect(
    computersPollingActive({
      foreground: true,
      split: false,
      computersOpen: true,
      tab: "computers",
      showHome: true,
    }),
  ).toBe(true);
  expect(
    computersPollingActive({
      foreground: true,
      split: false,
      computersOpen: true,
      tab: "computers",
      showHome: false,
    }),
  ).toBe(false);
  expect(
    computersPollingActive({
      foreground: false,
      split: true,
      computersOpen: true,
      tab: "computers",
      showHome: true,
    }),
  ).toBe(false);
});
