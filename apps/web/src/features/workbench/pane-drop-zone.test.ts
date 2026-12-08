import type { LayoutNode } from "@sigo/layout/contract";
import { describe, expect, test } from "vitest";

import {
  dropOverlayRect,
  dropZoneLabel,
  hitTestDropZone,
  type DropPoint,
  type DropZone,
} from "./pane-drop-zone.ts";
import type { Rect } from "./pane-layout.ts";

describe("hitTestDropZone", () => {
  // Inner target pane positioned clear of the 24px layout outer strips to test pure 5-zone math.
  const innerLayout: Rect = { x: 0, y: 0, width: 800, height: 600 };
  const innerPanes: ReadonlyMap<string, Rect> = new Map([
    ["p-source", { x: 0, y: 0, width: 194, height: 600 }],
    ["p-mid", { x: 200, y: 100, width: 400, height: 400 }],
  ]);

  test.each<{ name: string; point: DropPoint; expected: DropZone }>([
    {
      name: "left 25% strip interior",
      point: { x: 250, y: 300 },
      expected: { paneId: "p-mid", zone: "left" },
    },
    {
      name: "left 25% exact boundary",
      point: { x: 300, y: 300 },
      expected: { paneId: "p-mid", zone: "left" },
    },
    {
      name: "center just inside left boundary",
      point: { x: 301, y: 300 },
      expected: { paneId: "p-mid", zone: "center" },
    },
    {
      name: "center midpoint",
      point: { x: 400, y: 300 },
      expected: { paneId: "p-mid", zone: "center" },
    },
    {
      name: "center just inside right boundary",
      point: { x: 499, y: 300 },
      expected: { paneId: "p-mid", zone: "center" },
    },
    {
      name: "right 25% exact boundary",
      point: { x: 500, y: 300 },
      expected: { paneId: "p-mid", zone: "right" },
    },
    {
      name: "right 25% strip interior",
      point: { x: 550, y: 300 },
      expected: { paneId: "p-mid", zone: "right" },
    },
    {
      name: "top 25% strip interior",
      point: { x: 400, y: 150 },
      expected: { paneId: "p-mid", zone: "top" },
    },
    {
      name: "top 25% exact boundary",
      point: { x: 400, y: 200 },
      expected: { paneId: "p-mid", zone: "top" },
    },
    {
      name: "center just inside top boundary",
      point: { x: 400, y: 201 },
      expected: { paneId: "p-mid", zone: "center" },
    },
    {
      name: "center just inside bottom boundary",
      point: { x: 400, y: 399 },
      expected: { paneId: "p-mid", zone: "center" },
    },
    {
      name: "bottom 25% exact boundary",
      point: { x: 400, y: 400 },
      expected: { paneId: "p-mid", zone: "bottom" },
    },
    {
      name: "bottom 25% strip interior",
      point: { x: 400, y: 450 },
      expected: { paneId: "p-mid", zone: "bottom" },
    },
    // Corner tie-breaking: closest edge wins.
    {
      name: "top-left corner closer to left",
      point: { x: 210, y: 140 },
      expected: { paneId: "p-mid", zone: "left" },
    },
    {
      name: "top-left corner closer to top",
      point: { x: 240, y: 110 },
      expected: { paneId: "p-mid", zone: "top" },
    },
    {
      name: "top-right corner closer to right",
      point: { x: 590, y: 140 },
      expected: { paneId: "p-mid", zone: "right" },
    },
    {
      name: "top-right corner closer to top",
      point: { x: 560, y: 110 },
      expected: { paneId: "p-mid", zone: "top" },
    },
    {
      name: "bottom-left corner closer to left",
      point: { x: 210, y: 460 },
      expected: { paneId: "p-mid", zone: "left" },
    },
    {
      name: "bottom-left corner closer to bottom",
      point: { x: 240, y: 490 },
      expected: { paneId: "p-mid", zone: "bottom" },
    },
    {
      name: "bottom-right corner closer to right",
      point: { x: 590, y: 460 },
      expected: { paneId: "p-mid", zone: "right" },
    },
    {
      name: "bottom-right corner closer to bottom",
      point: { x: 560, y: 490 },
      expected: { paneId: "p-mid", zone: "bottom" },
    },
  ])("pane 5-zone boundary: $name", ({ point, expected }) => {
    expect(hitTestDropZone(innerPanes, innerLayout, point, null, "p-source")).toEqual(expected);
  });

  // 2-pane layout touching all four outer edges (x: 6..806, y: 6..606).
  const splitLayout: Rect = { x: 6, y: 6, width: 800, height: 600 };
  const splitPanes: ReadonlyMap<string, Rect> = new Map([
    ["p-left", { x: 6, y: 6, width: 397, height: 600 }],
    ["p-right", { x: 409, y: 6, width: 397, height: 600 }],
  ]);

  test.each<{ name: string; point: DropPoint; expected: DropZone | null }>([
    {
      name: "top outer 24px strip beats pane top zone",
      point: { x: 600, y: 20 },
      expected: { paneId: "root", zone: "top" },
    },
    {
      name: "top outer exact 24px boundary",
      point: { x: 600, y: 30 },
      expected: { paneId: "root", zone: "top" },
    },
    {
      name: "just past top outer strip falls through to pane top zone",
      point: { x: 600, y: 31 },
      expected: { paneId: "p-right", zone: "top" },
    },
    {
      name: "bottom outer 24px strip beats pane bottom zone",
      point: { x: 600, y: 595 },
      expected: { paneId: "root", zone: "bottom" },
    },
    {
      name: "right outer 24px strip beats pane right zone",
      point: { x: 795, y: 300 },
      expected: { paneId: "root", zone: "right" },
    },
    {
      name: "top-row source pane title bar (within 24px of layout top) cancels on self",
      point: { x: 150, y: 22 },
      expected: null,
    },
    {
      name: "source pane own left outer edge cancels on self",
      point: { x: 15, y: 300 },
      expected: null,
    },
    {
      name: "outer top strip stays active across divider gap",
      point: { x: 406, y: 18 },
      expected: { paneId: "root", zone: "top" },
    },
    { name: "source pane interior returns null", point: { x: 150, y: 300 }, expected: null },
    {
      name: "divider gap outside outer strips returns null",
      point: { x: 406, y: 300 },
      expected: null,
    },
    { name: "outside layout returns null", point: { x: -5, y: 300 }, expected: null },
  ])("layout outer edge priority: $name", ({ point, expected }) => {
    expect(hitTestDropZone(splitPanes, splitLayout, point, null, "p-left")).toEqual(expected);
  });

  test("left outer 24px strip activates when over a non-source pane", () => {
    expect(hitTestDropZone(splitPanes, splitLayout, { x: 15, y: 300 }, null, "p-right")).toEqual({
      paneId: "root",
      zone: "left",
    });
  });

  test.each<{
    name: string;
    panes: ReadonlyMap<string, Rect>;
    layout: Rect;
    source: string;
    previous: DropZone;
    point: DropPoint;
    expected: DropZone;
  }>([
    {
      name: "leaving pane left edge into center holds within 8px (at +4px)",
      panes: innerPanes,
      layout: innerLayout,
      source: "p-source",
      previous: { paneId: "p-mid", zone: "left" },
      point: { x: 304, y: 300 },
      expected: { paneId: "p-mid", zone: "left" },
    },
    {
      name: "leaving pane left edge into center holds at +7px",
      panes: innerPanes,
      layout: innerLayout,
      source: "p-source",
      previous: { paneId: "p-mid", zone: "left" },
      point: { x: 307, y: 300 },
      expected: { paneId: "p-mid", zone: "left" },
    },
    {
      name: "leaving pane left edge into center switches at +8px",
      panes: innerPanes,
      layout: innerLayout,
      source: "p-source",
      previous: { paneId: "p-mid", zone: "left" },
      point: { x: 308, y: 300 },
      expected: { paneId: "p-mid", zone: "center" },
    },
    {
      name: "leaving pane center into left edge holds at -7px",
      panes: innerPanes,
      layout: innerLayout,
      source: "p-source",
      previous: { paneId: "p-mid", zone: "center" },
      point: { x: 293, y: 300 },
      expected: { paneId: "p-mid", zone: "center" },
    },
    {
      name: "leaving pane center into left edge switches at -8px",
      panes: innerPanes,
      layout: innerLayout,
      source: "p-source",
      previous: { paneId: "p-mid", zone: "center" },
      point: { x: 292, y: 300 },
      expected: { paneId: "p-mid", zone: "left" },
    },
    {
      name: "corner seam holds left when crossing diagonal by 5px toward top",
      panes: innerPanes,
      layout: innerLayout,
      source: "p-source",
      previous: { paneId: "p-mid", zone: "left" },
      point: { x: 230, y: 125 },
      expected: { paneId: "p-mid", zone: "left" },
    },
    {
      name: "corner seam switches to top once past diagonal by 8px",
      panes: innerPanes,
      layout: innerLayout,
      source: "p-source",
      previous: { paneId: "p-mid", zone: "left" },
      point: { x: 233, y: 125 },
      expected: { paneId: "p-mid", zone: "top" },
    },
    {
      name: "leaving root top outer strip holds within 8px (dTop=29)",
      panes: splitPanes,
      layout: splitLayout,
      source: "p-left",
      previous: { paneId: "root", zone: "top" },
      point: { x: 600, y: 35 },
      expected: { paneId: "root", zone: "top" },
    },
    {
      name: "leaving root top outer strip switches at +8px (dTop=32)",
      panes: splitPanes,
      layout: splitLayout,
      source: "p-left",
      previous: { paneId: "root", zone: "top" },
      point: { x: 600, y: 38 },
      expected: { paneId: "p-right", zone: "top" },
    },
    {
      name: "entering root top outer strip from pane top holds within 8px (dTop=20)",
      panes: splitPanes,
      layout: splitLayout,
      source: "p-left",
      previous: { paneId: "p-right", zone: "top" },
      point: { x: 600, y: 26 },
      expected: { paneId: "p-right", zone: "top" },
    },
    {
      name: "entering root top outer strip from pane top switches at -8px (dTop=16)",
      panes: splitPanes,
      layout: splitLayout,
      source: "p-left",
      previous: { paneId: "p-right", zone: "top" },
      point: { x: 600, y: 22 },
      expected: { paneId: "root", zone: "top" },
    },
  ])("8px hysteresis: $name", ({ panes, layout, source, previous, point, expected }) => {
    expect(hitTestDropZone(panes, layout, point, previous, source)).toEqual(expected);
  });

  // Adjacent target panes separated by a 6px --pane-gap (clear of 24px outer strips).
  const gapLayout: Rect = { x: 0, y: 0, width: 1200, height: 800 };
  const horizontalGapPanes: ReadonlyMap<string, Rect> = new Map([
    ["p-source", { x: 0, y: 0, width: 194, height: 800 }],
    ["p-mid", { x: 200, y: 100, width: 400, height: 400 }],
    ["p-right", { x: 606, y: 100, width: 400, height: 400 }],
  ]);
  const verticalGapPanes: ReadonlyMap<string, Rect> = new Map([
    ["p-source", { x: 0, y: 0, width: 194, height: 800 }],
    ["p-top", { x: 200, y: 100, width: 400, height: 200 }],
    ["p-bottom", { x: 200, y: 306, width: 400, height: 200 }],
  ]);

  test.each<{
    name: string;
    panes: ReadonlyMap<string, Rect>;
    layout: Rect;
    source: string;
    previous: DropZone;
    point: DropPoint;
    expected: DropZone | null;
  }>([
    {
      name: "crossing 6px horizontal gap holds previous pane right edge (+3px)",
      panes: horizontalGapPanes,
      layout: gapLayout,
      source: "p-source",
      previous: { paneId: "p-mid", zone: "right" },
      point: { x: 603, y: 300 },
      expected: { paneId: "p-mid", zone: "right" },
    },
    {
      name: "entering adjacent pane within 8px of previous seam still holds (+7px)",
      panes: horizontalGapPanes,
      layout: gapLayout,
      source: "p-source",
      previous: { paneId: "p-mid", zone: "right" },
      point: { x: 607, y: 300 },
      expected: { paneId: "p-mid", zone: "right" },
    },
    {
      name: "crossing adjacent pane seam by 8px switches to neighbor left edge (+8px)",
      panes: horizontalGapPanes,
      layout: gapLayout,
      source: "p-source",
      previous: { paneId: "p-mid", zone: "right" },
      point: { x: 608, y: 300 },
      expected: { paneId: "p-right", zone: "left" },
    },
    {
      name: "crossing 6px vertical gap holds previous pane bottom edge (+3px)",
      panes: verticalGapPanes,
      layout: gapLayout,
      source: "p-source",
      previous: { paneId: "p-top", zone: "bottom" },
      point: { x: 400, y: 303 },
      expected: { paneId: "p-top", zone: "bottom" },
    },
    {
      name: "entering vertically adjacent pane at +7px still holds previous bottom edge",
      panes: verticalGapPanes,
      layout: gapLayout,
      source: "p-source",
      previous: { paneId: "p-top", zone: "bottom" },
      point: { x: 400, y: 307 },
      expected: { paneId: "p-top", zone: "bottom" },
    },
    {
      name: "crossing vertically adjacent pane seam by +8px switches to neighbor top edge",
      panes: verticalGapPanes,
      layout: gapLayout,
      source: "p-source",
      previous: { paneId: "p-top", zone: "bottom" },
      point: { x: 400, y: 308 },
      expected: { paneId: "p-bottom", zone: "top" },
    },
    {
      name: "moving >8px into empty space drops zone to null",
      panes: horizontalGapPanes,
      layout: gapLayout,
      source: "p-source",
      previous: { paneId: "p-mid", zone: "bottom" },
      point: { x: 400, y: 509 },
      expected: null,
    },
    {
      name: "holding zone across 6px gap next to source pane holds in gap",
      panes: splitPanes,
      layout: splitLayout,
      source: "p-left",
      previous: { paneId: "p-right", zone: "left" },
      point: { x: 406, y: 300 },
      expected: { paneId: "p-right", zone: "left" },
    },
    {
      name: "entering source pane rect cancels immediately even within 8px of adjacent target",
      panes: splitPanes,
      layout: splitLayout,
      source: "p-left",
      previous: { paneId: "p-right", zone: "left" },
      point: { x: 402, y: 300 },
      expected: null,
    },
    {
      name: "leaving layoutRect cancels immediately even within 8px of previous zone",
      panes: splitPanes,
      layout: splitLayout,
      source: "p-left",
      previous: { paneId: "p-right", zone: "right" },
      point: { x: 808, y: 300 },
      expected: null,
    },
  ])(
    "gap & pane-seam hysteresis: $name",
    ({ panes, layout, source, previous, point, expected }) => {
      expect(hitTestDropZone(panes, layout, point, previous, source)).toEqual(expected);
    },
  );

  test.each<{
    name: string;
    targetRect: Rect;
    layout: Rect;
    point: DropPoint;
    expected: DropZone;
  }>([
    {
      name: "narrow pane (< 192px wide) disables left edge and falls back to center",
      targetRect: { x: 200, y: 100, width: 180, height: 400 },
      layout: innerLayout,
      point: { x: 210, y: 300 },
      expected: { paneId: "p-target", zone: "center" },
    },
    {
      name: "narrow pane (< 192px wide) disables right edge and falls back to center",
      targetRect: { x: 200, y: 100, width: 180, height: 400 },
      layout: innerLayout,
      point: { x: 370, y: 300 },
      expected: { paneId: "p-target", zone: "center" },
    },
    {
      name: "narrow pane still offers top edge when height >= 192px",
      targetRect: { x: 200, y: 100, width: 180, height: 400 },
      layout: innerLayout,
      point: { x: 290, y: 120 },
      expected: { paneId: "p-target", zone: "top" },
    },
    {
      name: "short pane (< 192px tall) disables top/bottom edges and falls back to center",
      targetRect: { x: 200, y: 100, width: 400, height: 180 },
      layout: innerLayout,
      point: { x: 400, y: 110 },
      expected: { paneId: "p-target", zone: "center" },
    },
    {
      name: "short pane still offers left edge when width >= 192px",
      targetRect: { x: 200, y: 100, width: 400, height: 180 },
      layout: innerLayout,
      point: { x: 215, y: 190 },
      expected: { paneId: "p-target", zone: "left" },
    },
    {
      name: "pane at exact 192x192 threshold (half = 96px) offers edge zones",
      targetRect: { x: 200, y: 100, width: 192, height: 192 },
      layout: innerLayout,
      point: { x: 210, y: 196 },
      expected: { paneId: "p-target", zone: "left" },
    },
    {
      name: "tiny pane (< 192px on both axes) treats every area as center",
      targetRect: { x: 200, y: 100, width: 150, height: 150 },
      layout: innerLayout,
      point: { x: 205, y: 105 },
      expected: { paneId: "p-target", zone: "center" },
    },
    {
      name: "narrow layout (< 192px wide) disables root left/right outer strip and falls back to pane center",
      targetRect: { x: 95, y: 6, width: 85, height: 300 },
      layout: { x: 6, y: 6, width: 174, height: 300 },
      point: { x: 170, y: 150 },
      expected: { paneId: "p-target", zone: "center" },
    },
  ])("minimum pane size (96px): $name", ({ targetRect, layout, point, expected }) => {
    const panes: ReadonlyMap<string, Rect> = new Map([
      ["p-source", { x: 6, y: 6, width: 80, height: 300 }],
      ["p-target", targetRect],
    ]);
    expect(hitTestDropZone(panes, layout, point, null, "p-source")).toEqual(expected);
  });
});

describe("dropOverlayRect & dropZoneLabel", () => {
  const layoutRect: Rect = { x: 6, y: 6, width: 600, height: 300 };
  const rowPanes: ReadonlyMap<string, Rect> = new Map([
    ["p-left", { x: 6, y: 6, width: 297, height: 300 }],
    ["p-right", { x: 309, y: 6, width: 297, height: 300 }],
  ]);
  const columnPanes: ReadonlyMap<string, Rect> = new Map([
    ["p-top", { x: 6, y: 6, width: 600, height: 147 }],
    ["p-bottom", { x: 6, y: 159, width: 600, height: 147 }],
  ]);

  test("computes exact 6px-inset half rects for pane edges and full inset rect for center", () => {
    const target: ReadonlyMap<string, Rect> = new Map([
      ["p-t", { x: 100, y: 50, width: 400, height: 200 }],
    ]);
    expect(dropOverlayRect({ paneId: "p-t", zone: "left" }, target, layoutRect)).toEqual({
      x: 106,
      y: 56,
      width: 191,
      height: 188,
    });
    expect(dropOverlayRect({ paneId: "p-t", zone: "right" }, target, layoutRect)).toEqual({
      x: 303,
      y: 56,
      width: 191,
      height: 188,
    });
    expect(dropOverlayRect({ paneId: "p-t", zone: "top" }, target, layoutRect)).toEqual({
      x: 106,
      y: 56,
      width: 388,
      height: 91,
    });
    expect(dropOverlayRect({ paneId: "p-t", zone: "bottom" }, target, layoutRect)).toEqual({
      x: 106,
      y: 153,
      width: 388,
      height: 91,
    });
    expect(dropOverlayRect({ paneId: "p-t", zone: "center" }, target, layoutRect)).toEqual({
      x: 106,
      y: 56,
      width: 388,
      height: 188,
    });
    expect(dropOverlayRect({ paneId: "missing", zone: "left" }, target, layoutRect)).toBeNull();
  });

  test("computes layout outer edge bands touching the layout border sized as 1/(n+1)", () => {
    // Column with 2 vertical bands -> top/bottom outer edge is 1/3 (100px of 300px), matching PaneCard board.
    expect(dropOverlayRect({ paneId: "root", zone: "top" }, columnPanes, layoutRect)).toEqual({
      x: 6,
      y: 6,
      width: 600,
      height: 100,
    });
    expect(dropOverlayRect({ paneId: "root", zone: "bottom" }, columnPanes, layoutRect)).toEqual({
      x: 6,
      y: 206,
      width: 600,
      height: 100,
    });
    // Row with 2 horizontal bands -> left/right outer edge is 1/3 (200px of 600px), top is 1/2 (150px).
    expect(dropOverlayRect({ paneId: "root", zone: "left" }, rowPanes, layoutRect)).toEqual({
      x: 6,
      y: 6,
      width: 200,
      height: 300,
    });
    expect(dropOverlayRect({ paneId: "root", zone: "right" }, rowPanes, layoutRect)).toEqual({
      x: 406,
      y: 6,
      width: 200,
      height: 300,
    });
    expect(dropOverlayRect({ paneId: "root", zone: "top" }, rowPanes, layoutRect)).toEqual({
      x: 6,
      y: 6,
      width: 600,
      height: 150,
    });
    // Explicit post-insert root child count override (e.g. 4 post-insert children -> 1/4 share).
    expect(
      dropOverlayRect({ paneId: "root", zone: "right" }, rowPanes, layoutRect, {
        postInsertRootChildren: 4,
      }),
    ).toEqual({
      x: 456,
      y: 6,
      width: 150,
      height: 300,
    });
    expect(dropOverlayRect({ paneId: "root", zone: "center" }, rowPanes, layoutRect)).toBeNull();
  });

  test("computes exact post-insert root child share from tab root tree (Decision 0082)", () => {
    const block = (id: string): LayoutNode => ({ id, type: "block" });
    const twoChildRow: LayoutNode = { id: "r", type: "row", children: [block("a"), block("b")] };
    const threeChildCol: LayoutNode = {
      id: "c",
      type: "column",
      children: [block("a"), block("b"), block("c")],
    };
    const nestedCol: LayoutNode = {
      id: "c",
      type: "column",
      children: [block("a"), { id: "r", type: "row", children: [block("b"), block("c")] }],
    };

    // Direct child of same-direction 2-child root: row[a, b] moving b -> root:left yields 2 root children (50% = 300px).
    expect(
      dropOverlayRect({ paneId: "root", zone: "left" }, rowPanes, layoutRect, {
        root: twoChildRow,
        sourcePaneId: "b",
      }),
    ).toEqual({ x: 6, y: 6, width: 300, height: 300 });

    // Direct child of same-direction 3-child root: col[a, b, c] moving b -> root:top yields 3 root children (33.3% = 100px).
    expect(
      dropOverlayRect({ paneId: "root", zone: "top" }, columnPanes, layoutRect, {
        root: threeChildCol,
        sourcePaneId: "b",
      }),
    ).toEqual({ x: 6, y: 6, width: 600, height: 100 });

    // Perpendicular root: row[a, b] moving b -> root:top yields 2 root children (50% = 150px).
    expect(
      dropOverlayRect({ paneId: "root", zone: "top" }, rowPanes, layoutRect, {
        root: twoChildRow,
        sourcePaneId: "b",
      }),
    ).toEqual({ x: 6, y: 6, width: 600, height: 150 });

    // Nested child into 2-child same-direction root: col[a, row[b, c]] moving c -> root:top yields 3 root children (33.3% = 100px).
    expect(
      dropOverlayRect({ paneId: "root", zone: "top" }, columnPanes, layoutRect, {
        root: nestedCol,
        sourcePaneId: "c",
      }),
    ).toEqual({ x: 6, y: 6, width: 600, height: 100 });

    // Direct child of 2-child root with nested sibling: col[a, row[b, c]] moving a -> root:bottom collapses then wraps to 2 children (50% = 150px).
    expect(
      dropOverlayRect({ paneId: "root", zone: "bottom" }, columnPanes, layoutRect, {
        root: nestedCol,
        sourcePaneId: "a",
      }),
    ).toEqual({ x: 6, y: 156, width: 600, height: 150 });
  });

  test("exposes PaneCard ARIA labels for all 9 drop zones", () => {
    expect(dropZoneLabel({ paneId: "p-1", zone: "left" })).toBe("Drop to the left of this pane");
    expect(dropZoneLabel({ paneId: "p-1", zone: "right" })).toBe("Drop to the right of this pane");
    expect(dropZoneLabel({ paneId: "p-1", zone: "top" })).toBe("Drop above this pane");
    expect(dropZoneLabel({ paneId: "p-1", zone: "bottom" })).toBe("Drop below this pane");
    expect(dropZoneLabel({ paneId: "p-1", zone: "center" })).toBe("Swap with this pane");
    expect(dropZoneLabel({ paneId: "root", zone: "top" })).toBe(
      "Drop as a full-width row above the layout",
    );
    expect(dropZoneLabel({ paneId: "root", zone: "bottom" })).toBe(
      "Drop as a full-width row below the layout",
    );
    expect(dropZoneLabel({ paneId: "root", zone: "left" })).toBe(
      "Drop as a full-height column on the left of the layout",
    );
    expect(dropZoneLabel({ paneId: "root", zone: "right" })).toBe(
      "Drop as a full-height column on the right of the layout",
    );
  });
});
