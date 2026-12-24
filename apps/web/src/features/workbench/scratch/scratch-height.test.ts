// @vitest-environment node
import { expect, test } from "vitest";

import { heightLimits, sheetHeight } from "./scratch-height.ts";

test("is 40% of the panes until someone sets it", () => {
  expect(sheetHeight(undefined, 800)).toBe(320);
});

test("leaves some of the panes in view, and never gets too low to use", () => {
  expect(sheetHeight(2000, 800)).toBe(680);
  expect(sheetHeight(40, 800)).toBe(120);
  expect(sheetHeight(300, 800)).toBe(300);
});

test("fits in a very low window", () => {
  expect(heightLimits(100)).toEqual({ min: 100, max: 100 });
  expect(sheetHeight(undefined, 100)).toBe(100);
});
