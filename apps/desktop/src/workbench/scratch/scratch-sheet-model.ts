import { MOTION_DURATION, MOTION_EASING } from "@sigo/design-tokens";
import type { ScratchSnapshot } from "sigo-native";

/** Stage/grid bounds (points) measured by `DesktopShell` in window coordinates. */
export interface ScratchStageBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ScratchSheetRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** Inner (stored) sheet height before the 2px bottom outset. */
  readonly innerHeight: number;
}

/** Decision 0113 sheet constants shared by model, fixture capture, and native tests. */
export const SCRATCH_DEFAULT_HEIGHT_RATIO = 0.4;
export const SCRATCH_MIN_HEIGHT_PX = 120;
export const SCRATCH_MAX_HEIGHT_RATIO = 0.85;
export const SCRATCH_OUTSET_PX = 2;
export const SCRATCH_SLIDE_OFFSET_PX = 24;
export const SCRATCH_KEYBOARD_STEP_PX = 24;
export const SCRATCH_KEYBOARD_STEP_LARGE_PX = 64;

export const SCRATCH_SHEET_MOTION = {
  offsetPx: SCRATCH_SLIDE_OFFSET_PX,
  enter: {
    duration: MOTION_DURATION.base.value,
    easing: [...MOTION_EASING.enter] as [number, number, number, number],
  },
  exit: {
    duration: MOTION_DURATION.fast.value,
    easing: [...MOTION_EASING.exit] as [number, number, number, number],
  },
} as const;

/** Short root name for the single header (`Scratch · <name>`); never the full path. */
export function scratchRootName(snapshot: Pick<ScratchSnapshot, "name" | "root">): string {
  const name = snapshot.name.trim();
  if (name.length > 0) return name;
  const root = snapshot.root.trim().replace(/\/+$/, "");
  if (root.length === 0) return "";
  const index = root.lastIndexOf("/");
  return index >= 0 ? root.slice(index + 1) : root;
}

export function clampScratchInnerHeight(height: number, gridHeight: number): number {
  if (!Number.isFinite(height) || !Number.isFinite(gridHeight) || gridHeight <= 0) {
    return SCRATCH_MIN_HEIGHT_PX;
  }
  const min = Math.min(SCRATCH_MIN_HEIGHT_PX, gridHeight);
  const max = Math.max(min, Math.floor(gridHeight * SCRATCH_MAX_HEIGHT_RATIO));
  return Math.round(Math.min(max, Math.max(min, height)));
}

export function scratchHeightMin(gridHeight: number): number {
  return gridHeight > 0
    ? Math.min(SCRATCH_MIN_HEIGHT_PX, Math.round(gridHeight))
    : SCRATCH_MIN_HEIGHT_PX;
}

export function scratchHeightMax(gridHeight: number): number {
  const min = scratchHeightMin(gridHeight);
  return gridHeight > 0 ? Math.max(min, Math.floor(gridHeight * SCRATCH_MAX_HEIGHT_RATIO)) : min;
}

export function resolveScratchInnerHeight(
  snapshot: Pick<ScratchSnapshot, "heightPx" | "heightRatio">,
  gridHeight: number,
): number {
  const ratio =
    Number.isFinite(snapshot.heightRatio) && snapshot.heightRatio > 0
      ? snapshot.heightRatio
      : SCRATCH_DEFAULT_HEIGHT_RATIO;
  const base =
    Number.isFinite(snapshot.heightPx) && snapshot.heightPx > 0
      ? snapshot.heightPx
      : gridHeight * ratio;
  return clampScratchInnerHeight(base, gridHeight);
}

/**
 * Computes the outer sheet rectangle over the pane grid: outset 2px on free edges, default 40%
 * of grid height, or the whole grid when zoomed. Never mutates the underlying pane layout.
 */
export function computeScratchSheetRect(input: {
  readonly grid: ScratchStageBounds;
  readonly zoomed: boolean;
  readonly snapshot: Pick<ScratchSnapshot, "heightPx" | "heightRatio">;
  readonly dragHeightPx?: number | null;
}): ScratchSheetRect {
  const { grid, zoomed } = input;
  const outset = SCRATCH_OUTSET_PX;
  const width = Math.max(0, grid.width) + outset * 2;
  const left = grid.x - outset;
  if (zoomed) {
    const height = Math.max(0, grid.height) + outset * 2;
    return {
      left,
      top: grid.y - outset,
      width,
      height,
      innerHeight: Math.max(0, grid.height),
    };
  }
  const innerHeight =
    input.dragHeightPx !== undefined && input.dragHeightPx !== null
      ? clampScratchInnerHeight(input.dragHeightPx, grid.height)
      : resolveScratchInnerHeight(input.snapshot, grid.height);
  const height = innerHeight + outset;
  const bottom = grid.y + grid.height + outset;
  return {
    left,
    top: bottom - height,
    width,
    height,
    innerHeight,
  };
}

/** Fallback grid bounds for standalone fixtures without a measured `DesktopShell` stage. */
export function resolveScratchFallbackGrid(input: {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly sidebarCollapsed: boolean;
}): ScratchStageBounds | undefined {
  if (input.viewportWidth <= 0 || input.viewportHeight <= 0) return undefined;
  const sidebarInline = input.sidebarCollapsed ? 0 : 264;
  const padding = 6;
  const titleBarHeight = 44;
  const x = sidebarInline + padding;
  const y = titleBarHeight;
  const width = Math.max(0, input.viewportWidth - x - padding);
  const height = Math.max(0, input.viewportHeight - y - padding);
  if (width <= 0 || height <= 0) return undefined;
  return { x, y, width, height };
}

/** Whether the logical focus target belongs to the Scratch surface. */
export function scratchOwnsFocus(focusTarget: string): boolean {
  return (
    focusTarget === "scratch-input" ||
    focusTarget === "scratch-header" ||
    focusTarget === "scratch-search"
  );
}

export interface ScratchMenuState {
  readonly open: boolean;
  readonly canOpen: boolean;
  readonly disabledReason: string;
  readonly foregroundBusy: boolean;
}

export function scratchMenuStateFromSnapshot(
  snapshot: Pick<ScratchSnapshot, "open" | "canOpen" | "disabledReason" | "foregroundBusy">,
): ScratchMenuState {
  return {
    open: snapshot.open,
    canOpen: snapshot.canOpen,
    disabledReason: snapshot.disabledReason,
    foregroundBusy: snapshot.foregroundBusy,
  };
}

/** Hint shown when the Create menu Scratch row is disabled. */
export function scratchDisabledHint(reason: string): string {
  switch (reason) {
    case "offline":
      return "Computer offline";
    case "core_lost":
      return "Reconnect to continue";
    case "no_root":
      return "Choose a Space to open Scratch";
    default:
      return "Scratch is unavailable";
  }
}
