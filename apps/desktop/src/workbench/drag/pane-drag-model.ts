import { type LayoutShellSnapshot, SigoLayout, type StagePaneRectVm } from "sigo-native";

import { parseResolvedDropZone } from "./pane-drag-parse.ts";

export const PANE_DRAG_START_THRESHOLD = 4;
export const OUTER_DROP_EDGE_BAND = 24;
export const PANE_EDGE_DROP_FRACTION = 0.25;
export const DROP_ZONE_HYSTERESIS_PX = 8;
export const MIN_PANE_SPLIT_SIZE = 96;
export const DROP_OVERLAY_INSET = 6;

// oxlint-disable-next-line sigo/derive-from-schema -- NSH QuickJS desktop bundle has no @sigo/layout dependency; mirrors Rust sigo_layout_machine::MovePaneZone.
export type MovePaneZoneName = "center" | "left" | "right" | "top" | "bottom";

export interface StageRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PaneDragPayload {
  readonly kind: "sigo-pane";
  readonly spaceId: string;
  readonly tabId: string;
  readonly paneId: string;
  readonly terminalId: string;
  readonly title: string;
  readonly agentKey: string | null;
  readonly isAgent: boolean;
  readonly layoutVersion: number;
}

export type PaneDropTarget =
  | { readonly kind: "outer"; readonly zone: Exclude<MovePaneZoneName, "center"> }
  | { readonly kind: "pane"; readonly paneId: string; readonly zone: MovePaneZoneName }
  | { readonly kind: "tab"; readonly tabId: string }
  | { readonly kind: "tabBarEmpty" };

export interface ResolvedDropZone {
  readonly target: PaneDropTarget;
  readonly highlightRect: StageRect;
  readonly isSwap: boolean;
  readonly isOuter: boolean;
}

export interface CachedTabRect {
  readonly tabId: string;
  readonly rect: StageRect;
}

export interface TabBarDropRects {
  readonly barRect: StageRect;
  readonly tabs: readonly CachedTabRect[];
}

export function isPaneDragPayload(value: unknown): value is PaneDragPayload {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    record["kind"] === "sigo-pane" &&
    typeof record["spaceId"] === "string" &&
    typeof record["tabId"] === "string" &&
    typeof record["paneId"] === "string" &&
    typeof record["terminalId"] === "string" &&
    typeof record["title"] === "string" &&
    typeof record["layoutVersion"] === "number"
  );
}

export function isRemoteVersionConflictError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : JSON.stringify(error);
  return /conflict|version|stale|cas/i.test(message);
}

export function dropZoneAccessibilityLabel(target: PaneDropTarget | null): string {
  if (!target) return "";
  switch (target.kind) {
    case "outer":
      switch (target.zone) {
        case "left":
          return "Drop as a full-height column on the left of the layout";
        case "right":
          return "Drop as a full-height column on the right of the layout";
        case "top":
          return "Drop as a full-width row above the layout";
        case "bottom":
          return "Drop as a full-width row below the layout";
      }
    case "pane":
      switch (target.zone) {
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
    case "tab":
      return "Move pane into this tab";
    case "tabBarEmpty":
      return "Detach pane into a new tab";
  }
}

export function sameDropTarget(
  a: PaneDropTarget | null | undefined,
  b: PaneDropTarget | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "outer" && b.kind === "outer") {
    return a.zone === b.zone;
  }
  if (a.kind === "pane" && b.kind === "pane") {
    return a.paneId === b.paneId && a.zone === b.zone;
  }
  if (a.kind === "tab" && b.kind === "tab") {
    return a.tabId === b.tabId;
  }
  return a.kind === "tabBarEmpty" && b.kind === "tabBarEmpty";
}

function buildSolvedGeometryPayload(
  stageWidth: number,
  stageHeight: number,
  stagePanes: readonly StagePaneRectVm[],
): Record<string, unknown> {
  const gap = stagePanes.length > 4 ? 4 : 6;
  return {
    stage: { width: stageWidth, height: stageHeight },
    gap,
    panes: stagePanes.map((entry) => ({
      paneId: entry.paneId,
      rect: {
        x: entry.x,
        y: entry.y,
        width: entry.width,
        height: entry.height,
      },
      visible: entry.visible,
      zoomed: entry.zoomed,
    })),
    dividers: [],
  };
}

/**
 * Resolves the active stage drop zone by delegating synchronously to `sigo-layout-machine`
 * (`SigoLayout.resolveDropZone`), with a deterministic local mirror only when the native bridge
 * function is absent in standalone JS environments.
 */
export function resolveStageDropZone(params: {
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly stagePanes: readonly StagePaneRectVm[];
  readonly sourcePaneId: string;
  readonly rootChildCount: number;
  readonly x: number;
  readonly y: number;
  readonly previous: PaneDropTarget | null;
}): ResolvedDropZone | null {
  if (params.stageWidth <= 0 || params.stageHeight <= 0) return null;

  if (typeof SigoLayout?.resolveDropZone === "function") {
    try {
      const queryJson = JSON.stringify({
        geometry: buildSolvedGeometryPayload(
          params.stageWidth,
          params.stageHeight,
          params.stagePanes,
        ),
        sourcePaneId: params.sourcePaneId,
        rootChildCount: params.rootChildCount,
        x: params.x,
        y: params.y,
        previous: params.previous,
      });
      const raw = SigoLayout.resolveDropZone(queryJson);
      if (!raw || raw === "null") return null;
      return parseResolvedDropZone(raw);
    } catch {
      // Fall through to local mirror if native bridge is unavailable in standalone fixture.
    }
  }

  return resolveStageDropZoneFallback(params);
}

export function estimateRootChildCount(layout: LayoutShellSnapshot): number {
  const count = layout.stagePanes?.filter((p) => p.visible).length ?? layout.panes.length;
  return Math.max(1, Math.min(count, 4));
}

function rectContains(rect: StageRect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

function computeHighlightRectFallback(
  stageWidth: number,
  stageHeight: number,
  rootChildCount: number,
  panes: readonly StagePaneRectVm[],
  target: PaneDropTarget,
): StageRect | null {
  if (target.kind === "outer") {
    const share = 1 / (Math.max(1, rootChildCount) + 1);
    if (target.zone === "left" || target.zone === "right") {
      const bandW = Math.min(
        stageWidth * 0.5,
        Math.max(Math.min(MIN_PANE_SPLIT_SIZE, stageWidth * 0.5), stageWidth * share),
      );
      return {
        x: target.zone === "left" ? 0 : stageWidth - bandW,
        y: 0,
        width: bandW,
        height: stageHeight,
      };
    }
    const bandH = Math.min(
      stageHeight * 0.5,
      Math.max(Math.min(MIN_PANE_SPLIT_SIZE, stageHeight * 0.5), stageHeight * share),
    );
    return {
      x: 0,
      y: target.zone === "top" ? 0 : stageHeight - bandH,
      width: stageWidth,
      height: bandH,
    };
  }
  if (target.kind === "pane") {
    const pane = panes.find((p) => p.paneId === target.paneId && p.visible);
    if (!pane) return null;
    const inset = DROP_OVERLAY_INSET;
    const innerW = Math.max(0, pane.width - inset * 2);
    const innerH = Math.max(0, pane.height - inset * 2);
    const halfW = Math.max(0, pane.width * 0.5 - inset * 1.5);
    const halfH = Math.max(0, pane.height * 0.5 - inset * 1.5);
    switch (target.zone) {
      case "center":
        return { x: pane.x + inset, y: pane.y + inset, width: innerW, height: innerH };
      case "left":
        return { x: pane.x + inset, y: pane.y + inset, width: halfW, height: innerH };
      case "right":
        return {
          x: pane.x + pane.width - inset - halfW,
          y: pane.y + inset,
          width: halfW,
          height: innerH,
        };
      case "top":
        return { x: pane.x + inset, y: pane.y + inset, width: innerW, height: halfH };
      case "bottom":
        return {
          x: pane.x + inset,
          y: pane.y + pane.height - inset - halfH,
          width: innerW,
          height: halfH,
        };
    }
  }
  return null;
}

function resolveStageDropZoneFallback(params: {
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly stagePanes: readonly StagePaneRectVm[];
  readonly sourcePaneId: string;
  readonly rootChildCount: number;
  readonly x: number;
  readonly y: number;
  readonly previous: PaneDropTarget | null;
}): ResolvedDropZone | null {
  const { stageWidth, stageHeight, stagePanes, sourcePaneId, rootChildCount, x, y, previous } =
    params;
  if (x < 0 || x > stageWidth || y < 0 || y > stageHeight) return null;
  const visible = stagePanes.filter((p) => p.visible);
  if (visible.length < 2) return null;
  const gap = stagePanes.length > 4 ? 4 : 6;

  const distances: readonly [Exclude<MovePaneZoneName, "center">, number][] = [
    ["left", x],
    ["right", stageWidth - x],
    ["top", y],
    ["bottom", stageHeight - y],
  ];

  let outerZone: Exclude<MovePaneZoneName, "center"> | null = null;
  if (previous?.kind === "outer") {
    const prevEntry = distances.find(([z]) => z === previous.zone);
    const prevDist = prevEntry ? prevEntry[1] : Number.POSITIVE_INFINITY;
    const closer = distances
      .filter(
        ([z, d]) =>
          z !== previous.zone &&
          d <= OUTER_DROP_EDGE_BAND &&
          d + DROP_ZONE_HYSTERESIS_PX < prevDist,
      )
      .sort((a, b) => a[1] - b[1])[0];
    if (closer) {
      outerZone = closer[0];
    } else if (prevDist <= OUTER_DROP_EDGE_BAND + DROP_ZONE_HYSTERESIS_PX) {
      outerZone = previous.zone;
    }
  }
  if (!outerZone) {
    const fresh = distances
      .filter(([, d]) => d <= OUTER_DROP_EDGE_BAND)
      .sort((a, b) => a[1] - b[1])[0];
    if (fresh) outerZone = fresh[0];
  }
  if (outerZone) {
    const target: PaneDropTarget = { kind: "outer", zone: outerZone };
    const rect = computeHighlightRectFallback(
      stageWidth,
      stageHeight,
      rootChildCount,
      stagePanes,
      target,
    );
    if (!rect) return null;
    return { target, highlightRect: rect, isSwap: false, isOuter: true };
  }

  const targetPane = visible.find((p) =>
    rectContains({ x: p.x, y: p.y, width: p.width, height: p.height }, x, y),
  );
  if (!targetPane || targetPane.paneId === sourcePaneId) return null;

  const localX = Math.max(0, Math.min(targetPane.width, x - targetPane.x));
  const localY = Math.max(0, Math.min(targetPane.height, y - targetPane.y));
  const canSplitH = (targetPane.width - gap) * 0.5 >= MIN_PANE_SPLIT_SIZE;
  const canSplitV = (targetPane.height - gap) * 0.5 >= MIN_PANE_SPLIT_SIZE;
  const edgeW = targetPane.width * PANE_EDGE_DROP_FRACTION;
  const edgeH = targetPane.height * PANE_EDGE_DROP_FRACTION;

  let zone: MovePaneZoneName | null = null;
  if (previous?.kind === "pane" && previous.paneId === targetPane.paneId) {
    const prev = previous.zone;
    const holds =
      (prev === "left" && canSplitH && localX <= edgeW + DROP_ZONE_HYSTERESIS_PX) ||
      (prev === "right" &&
        canSplitH &&
        localX >= targetPane.width - edgeW - DROP_ZONE_HYSTERESIS_PX) ||
      (prev === "top" && canSplitV && localY <= edgeH + DROP_ZONE_HYSTERESIS_PX) ||
      (prev === "bottom" &&
        canSplitV &&
        localY >= targetPane.height - edgeH - DROP_ZONE_HYSTERESIS_PX) ||
      (prev === "center" &&
        (!canSplitH ||
          (localX >= edgeW - DROP_ZONE_HYSTERESIS_PX &&
            localX <= targetPane.width - edgeW + DROP_ZONE_HYSTERESIS_PX)) &&
        (!canSplitV ||
          (localY >= edgeH - DROP_ZONE_HYSTERESIS_PX &&
            localY <= targetPane.height - edgeH + DROP_ZONE_HYSTERESIS_PX)));
    if (holds) zone = prev;
  }

  if (!zone) {
    let best: [MovePaneZoneName, number] | null = null;
    const consider = (candidate: MovePaneZoneName, norm: number) => {
      if (!best || norm < best[1]) best = [candidate, norm];
    };
    if (canSplitH && edgeW > 0) {
      if (localX < edgeW) consider("left", localX / edgeW);
      else if (localX > targetPane.width - edgeW) {
        consider("right", (targetPane.width - localX) / edgeW);
      }
    }
    if (canSplitV && edgeH > 0) {
      if (localY < edgeH) consider("top", localY / edgeH);
      else if (localY > targetPane.height - edgeH) {
        consider("bottom", (targetPane.height - localY) / edgeH);
      }
    }
    zone = best ? best[0] : "center";
  }

  const target: PaneDropTarget = { kind: "pane", paneId: targetPane.paneId, zone };
  const rect = computeHighlightRectFallback(
    stageWidth,
    stageHeight,
    rootChildCount,
    stagePanes,
    target,
  );
  if (!rect) return null;
  return { target, highlightRect: rect, isSwap: zone === "center", isOuter: false };
}
