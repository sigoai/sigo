import { expect, test } from "vitest";

import { viewerNames, viewersLabel } from "./viewer-presence.ts";

test("viewerNames deduplicates across panes and formats local owner per host", () => {
  const phone = { kind: "device", name: "iPhone" } as const;
  expect(viewerNames([[phone], [phone, { kind: "device", name: null }]], true)).toEqual([
    "iPhone",
    "Another device",
  ]);
  expect(viewerNames([[{ kind: "computer" }]], false)).toEqual(["This computer"]);
  expect(viewerNames([[], []], false)).toEqual([]);
});

test("viewersLabel formats one, two, many, and empty presence", () => {
  expect(viewersLabel([])).toBeUndefined();
  expect(viewersLabel(["iPhone"])).toBe("iPhone is observing");
  expect(viewersLabel(["This computer"])).toBe("This computer is observing");
  expect(viewersLabel(["iPhone", "iPad"])).toBe("iPhone and iPad are observing");
  expect(viewersLabel(["This computer", "Another device"])).toBe(
    "This computer and Another device are observing",
  );
  expect(viewersLabel(["iPhone", "iPad", "Ada's iPhone"])).toBe(
    "iPhone and 2 other devices are observing",
  );
  expect(viewersLabel(["This computer", "iPhone", "iPad"])).toBe(
    "This computer and 2 other devices are observing",
  );
});
