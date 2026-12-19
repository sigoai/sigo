import { describe, expect, it } from "vitest";

import {
  formatRoiArg,
  gridPaneRoi,
  screenCenterOf,
  splitTreeRect,
  twoPaneDividerDragPoints,
} from "./geometry.ts";

describe("geometry", () => {
  it("computes single-pane and 4x3 grid ROIs cleanly for collapsed and open sidebar", () => {
    const collapsed = splitTreeRect({
      windowWidth: 1200,
      windowHeight: 800,
      sidebarCollapsed: true,
      hasLayoutTree: true,
    });
    const open = splitTreeRect({
      windowWidth: 1200,
      windowHeight: 800,
      sidebarCollapsed: false,
      hasLayoutTree: true,
    });
    expect(open.x - collapsed.x).toBe(228);
    expect(collapsed.width - open.width).toBe(228);

    const pane11 = gridPaneRoi(
      { windowWidth: 1200, windowHeight: 800, sidebarCollapsed: true, hasLayoutTree: true },
      4,
      3,
      3,
      2,
    );
    expect(pane11.width).toBeGreaterThan(200);
    expect(pane11.height).toBeGreaterThan(150);
    expect(pane11.x + pane11.width).toBeLessThan(1200);
    expect(pane11.y + pane11.height).toBeLessThan(800);
    expect(formatRoiArg(pane11)).toBe(`${pane11.x},${pane11.y},${pane11.width},${pane11.height}`);

    const center = screenCenterOf({ x: 200, y: 120 }, pane11);
    expect(center.x).toBeGreaterThan(1000);
    expect(center.y).toBeGreaterThan(700);
  });

  it("computes valid sigo.divider drag endpoints clamped inside the split tree", () => {
    const drag = twoPaneDividerDragPoints(
      { x: 200, y: 120 },
      { windowWidth: 1200, windowHeight: 800, sidebarCollapsed: true, hasLayoutTree: true },
      -240,
    );
    expect(drag.start.x).toBe(800);
    expect(drag.target.x).toBe(560);
    expect(drag.target.y).toBe(drag.start.y);

    // Extreme delta stays clamped inside the left pane minimum margin.
    const clamped = twoPaneDividerDragPoints(
      { x: 200, y: 120 },
      { windowWidth: 1200, windowHeight: 800, sidebarCollapsed: true, hasLayoutTree: true },
      -2000,
    );
    expect(clamped.target.x).toBeGreaterThan(200);
  });

  it("rejects out-of-bounds grid cells and impossibly small windows", () => {
    expect(() =>
      gridPaneRoi(
        { windowWidth: 1200, windowHeight: 800, sidebarCollapsed: true, hasLayoutTree: true },
        4,
        3,
        4,
        0,
      ),
    ).toThrow(/Invalid grid cell/);

    expect(() =>
      splitTreeRect({
        windowWidth: 200,
        windowHeight: 150,
        sidebarCollapsed: false,
        hasLayoutTree: true,
      }),
    ).toThrow(/insufficient split-tree area/);
  });
});
