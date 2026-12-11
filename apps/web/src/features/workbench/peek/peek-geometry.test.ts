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

test("bottom placement spans the full pane grid width with outset and clamps height", () => {
  const bounds = { left: 270, right: 1434, top: 44, bottom: 894 };
  expect(
    computePeekGeometry(bounds, {
      kind: "bottom",
      preferredHeight: Math.round(850 * 0.4),
      minHeight: 120,
      maxHeightRatio: 0.85,
      outset: 2,
    }),
  ).toEqual({
    left: 268,
    top: 554,
    width: 1168,
    height: 342,
  });

  // Clamped to minHeight when preferredHeight is tiny (but never taller than gridHeight)
  expect(
    computePeekGeometry(bounds, {
      kind: "bottom",
      preferredHeight: 40,
      minHeight: 120,
      maxHeightRatio: 0.85,
      outset: 2,
    }),
  ).toEqual({
    left: 268,
    top: 774,
    width: 1168,
    height: 122,
  });

  // Clamped to maxHeightRatio when preferredHeight exceeds the cap
  expect(
    computePeekGeometry(bounds, {
      kind: "bottom",
      preferredHeight: 820,
      minHeight: 120,
      maxHeightRatio: 0.85,
      outset: 2,
    }),
  ).toEqual({
    left: 268,
    top: 172,
    width: 1168,
    height: 724,
  });
});

test("bottom placement defaults to 40% of the pane grid when no preferred height is stored", () => {
  const bounds = { left: 270, right: 1434, top: 44, bottom: 894 };
  expect(
    computePeekGeometry(bounds, {
      kind: "bottom",
      minHeight: 120,
      outset: 2,
    }),
  ).toEqual({
    left: 268,
    top: 554,
    width: 1168,
    height: 342,
  });

  // Very short pane grid: clamps to grid height without pushing top above bounds.top.
  expect(
    computePeekGeometry(
      { left: 270, right: 1434, top: 44, bottom: 144 },
      { kind: "bottom", preferredHeight: 340, minHeight: 120, maxHeightRatio: 0.85, outset: 2 },
    ),
  ).toEqual({
    left: 268,
    top: 44,
    width: 1168,
    height: 102,
  });

  // Collapsed grid yields zero dimensions.
  expect(
    computePeekGeometry(
      { left: 270, right: 270, top: 44, bottom: 44 },
      { kind: "bottom", minHeight: 120, outset: 2 },
    ),
  ).toEqual({
    left: 270,
    top: 44,
    width: 0,
    height: 0,
  });
});

test("fill placement supports an optional outset for zoomed Scratch", () => {
  expect(
    computePeekGeometry(
      { left: 270, right: 1434, top: 44, bottom: 894 },
      { kind: "fill", outset: 2 },
    ),
  ).toEqual({
    left: 268,
    top: 42,
    width: 1168,
    height: 854,
  });

  expect(
    computePeekGeometry(
      { left: 270, right: 270, top: 44, bottom: 44 },
      { kind: "fill", outset: 2 },
    ),
  ).toEqual({
    left: 270,
    top: 42,
    width: 0,
    height: 0,
  });
});
