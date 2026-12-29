import { MOTION_DURATION, MOTION_EASING } from "@sigo/design-tokens";
import { expect, test } from "nsh/test";

import {
  clampScratchInnerHeight,
  computeScratchSheetRect,
  scratchDisabledHint,
  SCRATCH_SHEET_MOTION,
  scratchHiddenOffset,
  scratchMenuStateFromSnapshot,
  scratchOwnsFocus,
  scratchRootName,
} from "./scratch-sheet-model.ts";

test("Scratch sheet geometry: 40% grid + 2px bottom outset, zoom covers the stage, clamps resize", () => {
  const snapshot = { heightPx: 340, heightRatio: 0.4 };
  const grid = { x: 270, y: 44, width: 1164, height: 850 };
  const open = computeScratchSheetRect({ grid, zoomed: false, snapshot });
  expect(open).toEqual({ left: 268, top: 554, width: 1168, height: 342, innerHeight: 340 });

  const zoomed = computeScratchSheetRect({ grid, zoomed: true, snapshot });
  expect(zoomed).toEqual({ left: 268, top: 42, width: 1168, height: 854, innerHeight: 850 });

  expect(clampScratchInnerHeight(40, 850)).toBe(120);
  expect(clampScratchInnerHeight(900, 850)).toBe(722);
  const dragged = computeScratchSheetRect({
    grid,
    zoomed: false,
    snapshot,
    dragHeightPx: 500,
  });
  expect(dragged.innerHeight).toBe(500);
  expect(dragged.height).toBe(502);
  expect(dragged.top).toBe(394);
});

test("Scratch root name uses the short root only and never the full path", () => {
  expect(scratchRootName({ name: "sigo", root: "~/repos/sigo" })).toBe("sigo");
  expect(scratchRootName({ name: "", root: "/Users/dev/repos/herdr-core/" })).toBe("herdr-core");
  expect(scratchRootName({ name: "", root: "/" })).toBe("");
  expect(scratchOwnsFocus("scratch-input")).toBe(true);
  expect(scratchOwnsFocus("scratch-header")).toBe(true);
  expect(scratchOwnsFocus("scratch-search")).toBe(true);
  expect(scratchOwnsFocus("main-pane")).toBe(false);
});

test("Scratch menu states and disabled hints", () => {
  expect(
    scratchMenuStateFromSnapshot({
      open: true,
      availability: { canOpen: true, foregroundBusy: false, hasLiveSession: true },
      disabledReason: "",
    }),
  ).toEqual({
    open: true,
    canOpen: true,
    disabledReason: "",
    foregroundBusy: false,
  });
  expect(scratchDisabledHint("offline")).toBe("Computer offline");
  expect(scratchDisabledHint("core_lost")).toBe("Reconnect to continue");
  expect(scratchDisabledHint("no_root")).toBe("Choose a Space to open Scratch");
});

test("a hidden Scratch sheet clears the window bottom with its shadow", () => {
  const rect = { left: 0, top: 554, width: 1168, height: 342, innerHeight: 340 };
  expect(scratchHiddenOffset(rect, 900)).toBe(370);
  // Before the viewport is measured, its own height is the least it moves.
  expect(scratchHiddenOffset(rect, 0)).toBe(366);
});

test("Scratch motion uses shared motion tokens (250ms enter, 200ms exit, 300ms zoom)", () => {
  expect(SCRATCH_SHEET_MOTION.enter.duration).toBe(MOTION_DURATION.moderate.value);
  expect(SCRATCH_SHEET_MOTION.exit.duration).toBe(MOTION_DURATION.base.value);
  expect(SCRATCH_SHEET_MOTION.zoom.duration).toBe(MOTION_DURATION.slow.value);
  expect(SCRATCH_SHEET_MOTION.enter.easing).toEqual([...MOTION_EASING.emphasized]);
  expect(SCRATCH_SHEET_MOTION.zoom.easing).toEqual([...MOTION_EASING.emphasized]);
  expect(SCRATCH_SHEET_MOTION.exit.easing).toEqual([...MOTION_EASING.exit]);
});
