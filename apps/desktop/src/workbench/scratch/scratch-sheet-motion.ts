import {
  type Accessor,
  type AnimatedValue,
  effect,
  reduceMotion,
  type Signal,
  untracked,
} from "nsh";
import type { ScratchSnapshot } from "sigo-native";

import type { ShellSignals } from "../../shell/shell-signals.ts";
import { SCRATCH_SHEET_MOTION } from "./scratch-sheet-model.ts";

export interface ScratchSheetMotionInput {
  readonly scratch: Accessor<ScratchSnapshot>;
  readonly snapshot: ShellSignals;
  readonly reducedMotion?: Accessor<boolean>;
  readonly present: Signal<boolean>;
  readonly exiting: Signal<boolean>;
  readonly retained: Signal<ScratchSnapshot>;
  readonly slideY: AnimatedValue;
  /** Height added below the sheet while it changes size; `null` when no size change runs. */
  readonly zoomTail: Signal<number | null>;
  /** How far down the sheet at its current size moves to leave the window. */
  readonly hiddenOffset: Accessor<number>;
  /** Distance between the top edges of the zoomed and the restored sheet. */
  readonly zoomTravel: Accessor<number>;
}

/**
 * Runs the slide of the single sheet surface. Only `slideY` moves per frame: the sheet and its
 * terminal take their final size in the first frame, so a size change resizes the PTY once.
 */
export function installScratchSheetMotion(input: ScratchSheetMotionInput): void {
  const { slideY, present, exiting, zoomTail } = input;
  const initial = untracked(input.scratch);
  const motion = { open: false, zoomed: initial.zoomed, token: 0 };
  const prefersReducedMotion = (): boolean =>
    (input.reducedMotion?.() ?? false) || input.snapshot.window().reducedMotion || reduceMotion();

  const settle = (shown: boolean) => {
    motion.token += 1;
    exiting.set(false);
    zoomTail.set(null);
    slideY.set(0);
    present.set(shown);
  };

  const slide = (
    to: number,
    timing: { duration: number; easing: [number, number, number, number] },
    done: () => void,
  ) => {
    const token = ++motion.token;
    void slideY.timing(to, timing).then(({ finished }) => {
      if (finished && token === motion.token) done();
    });
  };

  /** Keeps the top edge where it is on screen while the sheet takes its new size. */
  const holdTopEdge = (zoomed: boolean) => {
    const travel = input.zoomTravel();
    zoomTail.set(zoomed ? 0 : travel);
    // The offset adds to the value of a running slide, so a reversal continues from there.
    slideY.setOffset(zoomed ? travel : -travel);
    slideY.flattenOffset();
  };

  effect(() => {
    const current = input.scratch();
    const reduced = prefersReducedMotion();
    untracked(() => {
      if (current.open) input.retained.set(current);
      const opened = current.open && !motion.open;
      const closed = !current.open && motion.open;
      const resized = current.open && current.zoomed !== motion.zoomed;
      motion.open = current.open;
      if (current.open) motion.zoomed = current.zoomed;

      if (reduced) {
        settle(current.open);
        return;
      }
      if (closed) {
        // The session ended or moved into a pane: its terminal is gone, so nothing slides out.
        if (current.phase === "hidden" && current.terminalId.length === 0) {
          settle(false);
          return;
        }
        if (!present()) return;
        exiting.set(true);
        slide(input.hiddenOffset(), SCRATCH_SHEET_MOTION.exit, () => settle(false));
        return;
      }
      if (!opened && !resized) return;
      if (!present()) slideY.set(input.hiddenOffset());
      else if (resized) holdTopEdge(current.zoomed);
      exiting.set(false);
      present.set(true);
      slide(0, opened ? SCRATCH_SHEET_MOTION.enter : SCRATCH_SHEET_MOTION.zoom, () =>
        zoomTail.set(null),
      );
    });
  });
}
