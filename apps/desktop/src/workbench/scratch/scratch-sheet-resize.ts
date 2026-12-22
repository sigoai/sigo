import { type Accessor, effect, signal } from "nsh";
import type { ScratchSnapshot } from "sigo-native";

import {
  clampScratchInnerHeight,
  resolveScratchInnerHeight,
  SCRATCH_KEYBOARD_STEP_LARGE_PX,
  SCRATCH_KEYBOARD_STEP_PX,
  type ScratchStageBounds,
  scratchHeightMax,
  scratchHeightMin,
} from "./scratch-sheet-model.ts";

export interface ScratchSheetResizeInput {
  readonly grid: Accessor<ScratchStageBounds | undefined>;
  readonly display: Accessor<ScratchSnapshot>;
  readonly scratch: Accessor<ScratchSnapshot>;
  readonly exiting: Accessor<boolean>;
  readonly onCommit: (clampedHeight: number) => void;
}

/** Drag/keyboard resize state; commits only the sheet height and never resizes layout panes. */
export function createScratchSheetResize(input: ScratchSheetResizeInput) {
  const dragHeight = signal<number | null>(null);
  const pendingHeight = signal<number | null>(null);
  const resizing = signal(false);
  const panStartY = signal(0);
  const panStartHeight = signal(0);

  const commitHeight = (innerHeight: number) => {
    const bounds = input.grid();
    if (!bounds) return;
    const clamped = clampScratchInnerHeight(innerHeight, bounds.height);
    pendingHeight.set(clamped);
    dragHeight.set(null);
    input.onCommit(clamped);
  };

  const handlePanStart = (event: { readonly origin: { readonly y: number } }) => {
    const bounds = input.grid();
    if (!bounds || input.exiting()) return;
    resizing.set(true);
    panStartY.set(event.origin.y);
    const startHeight = resolveScratchInnerHeight(input.display(), bounds.height);
    panStartHeight.set(startHeight);
    dragHeight.set(startHeight);
  };

  const handleMouseMove = (event: { readonly pagePosition: { readonly y: number } }) => {
    if (!resizing()) return;
    const bounds = input.grid();
    if (!bounds) return;
    dragHeight.set(
      clampScratchInnerHeight(
        panStartHeight() - (event.pagePosition.y - panStartY()),
        bounds.height,
      ),
    );
  };

  const handlePanEnd = (event: {
    readonly cancelled: boolean;
    readonly translation: { readonly y: number };
  }) => {
    if (!resizing()) return;
    resizing.set(false);
    if (event.cancelled) {
      dragHeight.set(null);
      return;
    }
    const bounds = input.grid();
    if (!bounds) {
      dragHeight.set(null);
      return;
    }
    commitHeight(panStartHeight() - event.translation.y);
  };

  const handleResizeKeyDown = (event: {
    readonly key: string;
    readonly modifiers: { readonly shift: boolean };
  }) => {
    if (input.exiting() || input.display().zoomed) return;
    const bounds = input.grid();
    if (!bounds) return;
    const current = resolveScratchInnerHeight(input.display(), bounds.height);
    const step = event.modifiers.shift ? SCRATCH_KEYBOARD_STEP_LARGE_PX : SCRATCH_KEYBOARD_STEP_PX;
    if (event.key === "ArrowUp") commitHeight(current + step);
    else if (event.key === "ArrowDown") commitHeight(current - step);
    else if (event.key === "Home") commitHeight(scratchHeightMin(bounds.height));
    else if (event.key === "End") commitHeight(scratchHeightMax(bounds.height));
  };

  effect(() => {
    const pending = pendingHeight();
    if (pending === null) return;
    const bounds = input.grid();
    if (!bounds) return;
    const actual = resolveScratchInnerHeight(input.scratch(), bounds.height);
    if (Math.abs(actual - pending) < 1) pendingHeight.set(null);
  });

  return {
    dragHeight,
    pendingHeight,
    resizing,
    handlePanStart,
    handleMouseMove,
    handlePanEnd,
    handleResizeKeyDown,
  };
}

export type ScratchSheetResizeController = ReturnType<typeof createScratchSheetResize>;
