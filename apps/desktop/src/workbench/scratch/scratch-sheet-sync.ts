import { type Accessor, effect, keymap } from "nsh";
import type { ScratchSnapshot } from "sigo-native";

import type { ScratchStageBounds, ScratchSheetRect } from "./scratch-sheet-model.ts";
import { scratchOwnsFocus } from "./scratch-sheet-model.ts";

export interface ScratchSheetGeometrySyncInput {
  readonly grid: Accessor<ScratchStageBounds | undefined>;
  readonly sheetRect: Accessor<ScratchSheetRect | undefined>;
  readonly present: Accessor<boolean>;
  readonly setStageGeometry: (width: number, height: number) => void;
  readonly setSheetSize: (width: number, height: number) => void;
}

export interface ScratchSheetFocusSyncInput {
  readonly scratch: Accessor<ScratchSnapshot>;
  readonly exiting: Accessor<boolean>;
  readonly focusTerminalSurface: () => void;
  readonly openAsPane: () => void;
}

/** Reports measured stage/sheet dimensions once per distinct size, never touching layout panes. */
export function installScratchSheetGeometrySync(input: ScratchSheetGeometrySyncInput): void {
  const reported = { grid: "", sheet: "" };
  effect(() => {
    const bounds = input.grid();
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;
    const key = `${Math.round(bounds.width)}x${Math.round(bounds.height)}`;
    if (key === reported.grid) return;
    reported.grid = key;
    input.setStageGeometry(bounds.width, bounds.height);
  });
  effect(() => {
    const rect = input.sheetRect();
    if (!rect || !input.present() || rect.width <= 0 || rect.height <= 0) return;
    const key = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
    if (key === reported.sheet) return;
    reported.sheet = key;
    input.setSheetSize(rect.width, rect.height);
  });
}

/** Restores terminal focus on readiness and binds `Cmd+Enter` only while Scratch owns focus. */
export function installScratchSheetFocusSync(input: ScratchSheetFocusSyncInput): void {
  const reported = { focusKey: "" };
  effect(() => {
    const current = input.scratch();
    const key = `${current.open}:${current.phase}:${current.focusTarget}`;
    if (key === reported.focusKey) return;
    reported.focusKey = key;
    if (
      current.open &&
      current.phase === "ready" &&
      current.focusTarget === "scratch-input" &&
      !input.exiting()
    ) {
      queueMicrotask(() => input.focusTerminalSurface());
    }
  });
  effect(() => {
    const current = input.scratch();
    if (!current.open || input.exiting() || !scratchOwnsFocus(current.focusTarget)) return;
    try {
      return keymap.bind(
        "cmd+enter",
        () => {
          if (input.scratch().phase === "ready") input.openAsPane();
        },
        { when: "always", repeat: false, overFocused: true },
      );
    } catch {
      return;
    }
  });
}
