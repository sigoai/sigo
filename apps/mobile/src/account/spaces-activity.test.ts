import { expect, test } from "vitest";

import { spacesPollingActive } from "./spaces-activity.ts";

// SIGO-195 review A9: stop polling layouts every 5s once Spaces is collapsed on iPad.

test("宽窗口只有 Spaces 展开时才轮询；收起后停", () => {
  expect(
    spacesPollingActive({
      foreground: true,
      split: true,
      spacesOpen: true,
      tab: "spaces",
      showHome: false,
    }),
  ).toBe(true);
  expect(
    spacesPollingActive({
      foreground: true,
      split: true,
      spacesOpen: false,
      tab: "spaces",
      showHome: false,
    }),
  ).toBe(false);
});

test("窄窗口仍以 Spaces 标签是否盖住终端为准，App 后台总是停", () => {
  expect(
    spacesPollingActive({
      foreground: true,
      split: false,
      spacesOpen: true,
      tab: "spaces",
      showHome: true,
    }),
  ).toBe(true);
  expect(
    spacesPollingActive({
      foreground: true,
      split: false,
      spacesOpen: true,
      tab: "spaces",
      showHome: false,
    }),
  ).toBe(false);
  expect(
    spacesPollingActive({
      foreground: false,
      split: true,
      spacesOpen: true,
      tab: "spaces",
      showHome: true,
    }),
  ).toBe(false);
});
