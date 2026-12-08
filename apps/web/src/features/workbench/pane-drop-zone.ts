import {
  applyMovePane,
  type LayoutNode,
  type MovePaneTarget,
  type MovePaneZone,
} from "@sigo/layout/contract";

import type { Rect } from "./pane-layout.ts";
import { MIN_PANE_PIXELS } from "./split-weights.ts";

/** Resolved drop target for a pane drag: another pane's zone or an outer layout edge. */
export type DropZone = MovePaneTarget;

/** Pointer coordinates in stage-local CSS pixels (same coordinate space as `CanvasStage` rects). */
export interface DropPoint {
  readonly x: number;
  readonly y: number;
}

type EdgeZone = Exclude<MovePaneZone, "center">;

const EDGE_ZONES: readonly EdgeZone[] = ["top", "bottom", "left", "right"];

/** Outer 25% strip on each edge of a target pane (Decision 0082). */
const PANE_EDGE_RATIO = 0.25;

/** Outer layout edge strip taking priority over pane edge zones (Decision 0082). */
const OUTER_EDGE_STRIP_PX = 24;

/** Pointer travel past a zone boundary required before switching away from the active zone (Decision 0082). */
const HYSTERESIS_PX = 8;

/** Inset inside the target pane for drop-zone overlays (Decision 0082, PaneCard board). */
const OVERLAY_INSET = 6;

/** Half of the 6px center gap between opposing half-pane overlays (`calc(50% - 9px)` on the PaneCard board). */
const HALF_CENTER_GAP = 3;

function containsPoint(rect: Rect, point: DropPoint): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

function edgeDistance(rect: Rect, point: DropPoint, edge: EdgeZone): number {
  switch (edge) {
    case "left":
      return point.x - rect.x;
    case "right":
      return rect.x + rect.width - point.x;
    case "top":
      return point.y - rect.y;
    case "bottom":
      return rect.y + rect.height - point.y;
  }
}

/** Width/height of a pane's edge drop strip, or 0 when splitting that axis would leave either half below `MIN_PANE_PIXELS`. */
function paneEdgeStrip(rect: Rect, edge: EdgeZone): number {
  const span = edge === "left" || edge === "right" ? rect.width : rect.height;
  return span / 2 >= MIN_PANE_PIXELS ? span * PANE_EDGE_RATIO : 0;
}

function outerEdgeAvailable(layoutRect: Rect, edge: EdgeZone): boolean {
  const span = edge === "left" || edge === "right" ? layoutRect.width : layoutRect.height;
  return span >= MIN_PANE_PIXELS * 2;
}

function hasDropTargetPane(
  paneRects: ReadonlyMap<string, Rect>,
  sourcePaneId: string | undefined,
): boolean {
  for (const paneId of paneRects.keys()) {
    if (paneId !== sourcePaneId) return true;
  }
  return false;
}

function hitTestOuterEdge(layoutRect: Rect, point: DropPoint): DropZone | null {
  let bestEdge: EdgeZone | null = null;
  let bestDistance = Infinity;
  for (const edge of EDGE_ZONES) {
    if (!outerEdgeAvailable(layoutRect, edge)) continue;
    const distance = edgeDistance(layoutRect, point, edge);
    if (distance <= OUTER_EDGE_STRIP_PX && distance < bestDistance) {
      bestDistance = distance;
      bestEdge = edge;
    }
  }
  return bestEdge ? { paneId: "root", zone: bestEdge } : null;
}

function hitTestPaneZone(rect: Rect, point: DropPoint): MovePaneZone {
  let bestEdge: EdgeZone | null = null;
  let bestDistance = Infinity;
  for (const edge of EDGE_ZONES) {
    const strip = paneEdgeStrip(rect, edge);
    if (strip <= 0) continue;
    const distance = edgeDistance(rect, point, edge);
    if (distance <= strip && distance < bestDistance) {
      bestDistance = distance;
      bestEdge = edge;
    }
  }
  return bestEdge ?? "center";
}

function isInSourcePane(
  paneRects: ReadonlyMap<string, Rect>,
  point: DropPoint,
  sourcePaneId: string | undefined,
): boolean {
  if (!sourcePaneId) return false;
  const sourceRect = paneRects.get(sourcePaneId);
  return sourceRect !== undefined && containsPoint(sourceRect, point);
}

function zoneBox(rect: Rect, zone: MovePaneZone): Rect {
  const leftStrip = paneEdgeStrip(rect, "left");
  const rightStrip = paneEdgeStrip(rect, "right");
  const topStrip = paneEdgeStrip(rect, "top");
  const bottomStrip = paneEdgeStrip(rect, "bottom");
  switch (zone) {
    case "left":
      return { x: rect.x, y: rect.y, width: leftStrip, height: rect.height };
    case "right":
      return {
        x: rect.x + rect.width - rightStrip,
        y: rect.y,
        width: rightStrip,
        height: rect.height,
      };
    case "top":
      return { x: rect.x, y: rect.y, width: rect.width, height: topStrip };
    case "bottom":
      return {
        x: rect.x,
        y: rect.y + rect.height - bottomStrip,
        width: rect.width,
        height: bottomStrip,
      };
    case "center":
      return {
        x: rect.x + leftStrip,
        y: rect.y + topStrip,
        width: Math.max(0, rect.width - leftStrip - rightStrip),
        height: Math.max(0, rect.height - topStrip - bottomStrip),
      };
  }
}

function distanceOutsideRect(rect: Rect, point: DropPoint): number {
  const dx = Math.max(rect.x - point.x, point.x - (rect.x + rect.width), 0);
  const dy = Math.max(rect.y - point.y, point.y - (rect.y + rect.height), 0);
  return Math.max(dx, dy);
}

function resolveRawZone(
  paneRects: ReadonlyMap<string, Rect>,
  layoutRect: Rect,
  point: DropPoint,
  sourcePaneId: string | undefined,
): DropZone | null {
  if (!containsPoint(layoutRect, point)) return null;
  if (!hasDropTargetPane(paneRects, sourcePaneId)) return null;
  // Cancel on the dragged pane's own rect before outer-edge hit-testing so a top-row pane's
  // 32px header (center at y=16 <= 24px) never triggers `root:top` on its own title bar.
  if (isInSourcePane(paneRects, point, sourcePaneId)) return null;

  const outer = hitTestOuterEdge(layoutRect, point);
  if (outer) return outer;

  for (const [paneId, rect] of paneRects) {
    if (paneId === sourcePaneId) continue;
    if (containsPoint(rect, point)) {
      return { paneId, zone: hitTestPaneZone(rect, point) };
    }
  }
  return null;
}

function holdsPreviousZone(
  previous: DropZone,
  raw: DropZone | null,
  paneRects: ReadonlyMap<string, Rect>,
  layoutRect: Rect,
  point: DropPoint,
  sourcePaneId: string | undefined,
): boolean {
  if (previous.paneId === "root") {
    if (previous.zone === "center" || !outerEdgeAvailable(layoutRect, previous.zone)) return false;
    const prevDist = edgeDistance(layoutRect, point, previous.zone);
    if (prevDist >= OUTER_EDGE_STRIP_PX + HYSTERESIS_PX) return false;
    if (raw && raw.paneId === "root" && raw.zone !== "center") {
      return prevDist - edgeDistance(layoutRect, point, raw.zone) < HYSTERESIS_PX;
    }
    return true;
  }

  if (previous.paneId === sourcePaneId) return false;
  const prevRect = paneRects.get(previous.paneId);
  if (!prevRect) return false;
  if (previous.zone !== "center" && paneEdgeStrip(prevRect, previous.zone) <= 0) return false;

  // Hold the previous zone across inter-pane gaps and adjacent pane seams until pointer travels >= 8px past its boundary.
  if (distanceOutsideRect(zoneBox(prevRect, previous.zone), point) >= HYSTERESIS_PX) {
    return false;
  }

  if (raw && raw.paneId === "root") {
    if (raw.zone === "center") return false;
    return OUTER_EDGE_STRIP_PX - edgeDistance(layoutRect, point, raw.zone) < HYSTERESIS_PX;
  }

  if (
    raw &&
    raw.paneId === previous.paneId &&
    previous.zone !== "center" &&
    raw.zone !== "center"
  ) {
    return (
      edgeDistance(prevRect, point, previous.zone) - edgeDistance(prevRect, point, raw.zone) <
      HYSTERESIS_PX
    );
  }

  return true;
}

/**
 * Resolve the active drop zone at `point` (stage-local CSS pixels).
 *
 * Priority & rules (Decision 0082, SIGO-437):
 * - Leaving `layoutRect` or entering `sourcePaneId`'s own rect cancels immediately (`null`).
 * - Outer 24px strip along the 4 edges of `layoutRect` takes priority over target pane zones.
 * - Each target pane (excluding `sourcePaneId`) has 5 zones: outer 25% strip on each edge
 *   (closest edge wins in corners) and inner center (swap).
 * - Edge zones that would split a pane below `MIN_PANE_PIXELS` (96px) fall back to `center`.
 * - Once `previousZone` is active, the pointer must move 8px past the zone boundary to switch
 *   (including across 6px `--pane-gap` dividers and adjacent pane seams).
 */
export function hitTestDropZone(
  paneRects: ReadonlyMap<string, Rect>,
  layoutRect: Rect,
  point: DropPoint,
  previousZone: DropZone | null,
  sourcePaneId?: string,
): DropZone | null {
  if (!containsPoint(layoutRect, point)) return null;
  if (!hasDropTargetPane(paneRects, sourcePaneId)) return null;
  if (isInSourcePane(paneRects, point, sourcePaneId)) return null;

  const raw = resolveRawZone(paneRects, layoutRect, point, sourcePaneId);
  if (
    previousZone &&
    (!raw || previousZone.paneId !== raw.paneId || previousZone.zone !== raw.zone) &&
    holdsPreviousZone(previousZone, raw, paneRects, layoutRect, point, sourcePaneId)
  ) {
    return previousZone;
  }
  return raw;
}

/** Count disjoint bands spanned by `paneRects` along one axis to estimate root child count when no tree is supplied. */
function countAxisBands(
  paneRects: ReadonlyMap<string, Rect>,
  vertical: boolean,
  excludePaneId?: string,
): number {
  if (paneRects.size === 0) return 2;
  const intervals: Array<[number, number]> = [];
  for (const [paneId, rect] of paneRects) {
    if (paneId === excludePaneId) continue;
    const start = vertical ? rect.y : rect.x;
    const end = start + (vertical ? rect.height : rect.width);
    if (end > start) intervals.push([start, end]);
  }
  if (intervals.length === 0) return 1;
  intervals.sort((a, b) => a[0] - b[0]);
  let bands = 1;
  let currentEnd = intervals[0]?.[1] ?? 0;
  for (let index = 1; index < intervals.length; index++) {
    const interval = intervals[index];
    if (!interval) continue;
    if (interval[0] < currentEnd) {
      currentEnd = Math.max(currentEnd, interval[1]);
    } else {
      bands += 1;
      currentEnd = interval[1];
    }
  }
  return bands;
}

/**
 * Exact post-insert root child count for a layout outer-edge drop (Decision 0082).
 * Uses `applyMovePane` so the preview band's `1 / N` share always matches the resulting layout,
 * including direct children of a same-direction root and collapsed wrappers.
 */
function postInsertRootChildCount(root: LayoutNode, sourcePaneId: string, zone: DropZone): number {
  if (zone.paneId !== "root" || zone.zone === "center") return 2;
  const moved = applyMovePane(root, { paneId: sourcePaneId, target: zone });
  if (moved.kind === "updated" && (moved.root.type === "row" || moved.root.type === "column")) {
    return Math.max(2, moved.root.children?.length ?? 2);
  }
  const splitType = zone.zone === "left" || zone.zone === "right" ? "row" : "column";
  if (root.type === splitType && root.children && root.children.length > 0) {
    return root.children.length;
  }
  return 2;
}

export interface DropOverlayOptions {
  /** Tab layout tree: paired with `sourcePaneId` to compute exact post-insert outer-edge root child share. */
  readonly root?: LayoutNode | undefined;
  /** Dragged pane ID for exact post-insert root child counting. */
  readonly sourcePaneId?: string | undefined;
  /** Explicit post-insert root child count override (minimum 2). */
  readonly postInsertRootChildren?: number | undefined;
}

/**
 * Compute the stage-local rectangle drawn for `zone` (Decision 0082, PaneCard board):
 * - Pane edges: exact half of target pane inset 6px (3px clear of the center line).
 * - Pane center: full target pane inset 6px.
 * - Layout outer edge: band flush with the layout border sized as `1 / postInsertRootChildren`.
 */
export function dropOverlayRect(
  zone: DropZone,
  paneRects: ReadonlyMap<string, Rect>,
  layoutRect: Rect,
  options?: DropOverlayOptions,
): Rect | null {
  if (zone.paneId === "root") {
    if (zone.zone === "center") return null;
    const vertical = zone.zone === "top" || zone.zone === "bottom";
    const postInsertChildren =
      options?.postInsertRootChildren !== undefined
        ? Math.max(2, Math.floor(options.postInsertRootChildren))
        : options?.root && options.sourcePaneId
          ? postInsertRootChildCount(options.root, options.sourcePaneId, zone)
          : countAxisBands(paneRects, vertical, options?.sourcePaneId) + 1;
    const share = 1 / postInsertChildren;
    switch (zone.zone) {
      case "top":
        return {
          x: layoutRect.x,
          y: layoutRect.y,
          width: layoutRect.width,
          height: layoutRect.height * share,
        };
      case "bottom": {
        const height = layoutRect.height * share;
        return {
          x: layoutRect.x,
          y: layoutRect.y + layoutRect.height - height,
          width: layoutRect.width,
          height,
        };
      }
      case "left":
        return {
          x: layoutRect.x,
          y: layoutRect.y,
          width: layoutRect.width * share,
          height: layoutRect.height,
        };
      case "right": {
        const width = layoutRect.width * share;
        return {
          x: layoutRect.x + layoutRect.width - width,
          y: layoutRect.y,
          width,
          height: layoutRect.height,
        };
      }
    }
  }

  const target = paneRects.get(zone.paneId);
  if (!target) return null;
  const innerWidth = Math.max(0, target.width - OVERLAY_INSET * 2);
  const innerHeight = Math.max(0, target.height - OVERLAY_INSET * 2);
  const halfWidth = Math.max(0, target.width / 2 - OVERLAY_INSET - HALF_CENTER_GAP);
  const halfHeight = Math.max(0, target.height / 2 - OVERLAY_INSET - HALF_CENTER_GAP);

  switch (zone.zone) {
    case "left":
      return {
        x: target.x + OVERLAY_INSET,
        y: target.y + OVERLAY_INSET,
        width: halfWidth,
        height: innerHeight,
      };
    case "right":
      return {
        x: target.x + target.width - OVERLAY_INSET - halfWidth,
        y: target.y + OVERLAY_INSET,
        width: halfWidth,
        height: innerHeight,
      };
    case "top":
      return {
        x: target.x + OVERLAY_INSET,
        y: target.y + OVERLAY_INSET,
        width: innerWidth,
        height: halfHeight,
      };
    case "bottom":
      return {
        x: target.x + OVERLAY_INSET,
        y: target.y + target.height - OVERLAY_INSET - halfHeight,
        width: innerWidth,
        height: halfHeight,
      };
    case "center":
      return {
        x: target.x + OVERLAY_INSET,
        y: target.y + OVERLAY_INSET,
        width: innerWidth,
        height: innerHeight,
      };
  }
}

/** Accessible region label matching the PaneCard board `drop*` states (Decision 0082). */
export function dropZoneLabel(zone: DropZone): string {
  if (zone.paneId === "root") {
    switch (zone.zone) {
      case "top":
        return "Drop as a full-width row above the layout";
      case "bottom":
        return "Drop as a full-width row below the layout";
      case "left":
        return "Drop as a full-height column on the left of the layout";
      case "right":
        return "Drop as a full-height column on the right of the layout";
      case "center":
        return "Swap with this pane";
    }
  }
  switch (zone.zone) {
    case "left":
      return "Drop to the left of this pane";
    case "right":
      return "Drop to the right of this pane";
    case "top":
      return "Drop above this pane";
    case "bottom":
      return "Drop below this pane";
    case "center":
      return "Swap with this pane";
  }
}
