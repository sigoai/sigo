import { type Accessor, type AnimatedNode, createAnimatedValue, effect, signal } from "nsh";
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
  const panY = createAnimatedValue(0);
  const drag = signal<{ startHeight: number; offset: AnimatedNode; tail: number } | null>(null);
  const pendingHeight = signal<number | null>(null);

  const commitHeight = (innerHeight: number) => {
    const bounds = input.grid();
    if (!bounds) return;
    const clamped = clampScratchInnerHeight(innerHeight, bounds.height);
    pendingHeight.set(clamped);
    input.onCommit(clamped);
  };

  const handlePanStart = () => {
    const bounds = input.grid();
    if (!bounds || input.exiting() || input.display().zoomed) return;
    const startHeight =
      pendingHeight() ?? resolveScratchInnerHeight(input.display(), bounds.height);
    const min = scratchHeightMin(bounds.height);
    const max = scratchHeightMax(bounds.height);
    if (min === max) return;
    // The native pan tracks the pointer outside the handle. Move the sheet over a clipped
    // tail so the terminal keeps its grid until release.
    const range = [startHeight - max, startHeight - min];
    drag.set({
      startHeight,
      offset: panY.interpolate({ inputRange: range, outputRange: range }),
      tail: max - startHeight,
    });
  };

  const handlePanEnd = (event: {
    readonly cancelled: boolean;
    readonly translation: { readonly y: number };
  }) => {
    const current = drag();
    drag.set(null);
    panY.set(0);
    if (current && !event.cancelled) commitHeight(current.startHeight - event.translation.y);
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
    drag,
    panY,
    pendingHeight,
    handlePanStart,
    handlePanEnd,
    handleResizeKeyDown,
  };
}

export type ScratchSheetResizeController = ReturnType<typeof createScratchSheetResize>;
