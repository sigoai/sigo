import { expect, it } from "vitest";

import { fitTaskViewTabs } from "./fit-task-view-tabs.ts";

const fit = (available: number, openIndex: number) =>
  fitTaskViewTabs({ widths: [50, 50, 50, 20, 50], openIndex, available, moreWidth: 40, gap: 2 });

it("shows every tab while they fit, without room for More", () => {
  expect(fit(230, 0)).toEqual([0, 1, 2, 3, 4]);
});

it("keeps the open tab and leaves out the last ones first", () => {
  expect(fit(229, 0)).toEqual([0, 1, 2, 3]);
  expect(fit(229, 4)).toEqual([0, 1, 4]);
  expect(fit(100, 0)).toEqual([0]);
  expect(fit(100, 4)).toEqual([4]);
  expect(fit(0, 2)).toEqual([2]);
});
