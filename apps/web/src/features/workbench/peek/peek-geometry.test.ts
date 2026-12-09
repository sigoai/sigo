// @vitest-environment node

import { expect, test } from "vitest";

import { computePeekGeometry } from "./peek-geometry.ts";

test("fill placement covers exactly the pane area without the File Peek minimum height or outset", () => {
  expect(
    computePeekGeometry({ left: 276, right: 1624, top: 52, bottom: 152 }, { kind: "fill" }),
  ).toEqual({ left: 276, top: 52, width: 1348, height: 100 });
});

const anchored = {
  kind: "anchored",
  preferredWidth: 820,
  minVisibleGridWidth: 320,
  minHeight: 120,
  outset: 1,
} as const;

test("wide File Peek anchors to the right and covers the pane ring", () => {
  expect(computePeekGeometry({ left: 276, right: 1624, top: 52, bottom: 900 }, anchored)).toEqual({
    left: 804,
    top: 51,
    width: 821,
    height: 850,
  });
});

test("narrow File Peek covers the grid unless the user chooses a smaller width", () => {
  const bounds = { left: 276, right: 1144, top: 52, bottom: 900 };
  expect(computePeekGeometry(bounds, anchored)).toEqual({
    left: 275,
    top: 51,
    width: 870,
    height: 850,
  });
  expect(computePeekGeometry(bounds, { ...anchored, preferredWidth: 520 })).toEqual({
    left: 624,
    top: 51,
    width: 521,
    height: 850,
  });
});
