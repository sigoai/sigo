import { type Accessor, type AnimatedValue, effect, reduceMotion, type Signal } from "nsh";
import type { ScratchSnapshot } from "sigo-native";

import type { ShellSignals } from "../../shell/shell-signals.ts";
import { SCRATCH_SHEET_MOTION, SCRATCH_SLIDE_OFFSET_PX } from "./scratch-sheet-model.ts";

export interface ScratchSheetMotionInput {
  readonly scratch: Accessor<ScratchSnapshot>;
  readonly snapshot: ShellSignals;
  readonly reducedMotion?: Accessor<boolean>;
  readonly present: Signal<boolean>;
  readonly exiting: Signal<boolean>;
  readonly retained: Signal<ScratchSnapshot>;
  readonly slideY: AnimatedValue;
}

/** Hosts the single-surface presence/slide effect (enter 200ms, exit 150ms, reduced motion direct). */
export function installScratchSheetMotion(input: ScratchSheetMotionInput): void {
  const motion = { prevOpen: false, prevReduced: false, token: 0 };
  const prefersReducedMotion = (): boolean =>
    (input.reducedMotion?.() ?? false) || input.snapshot.window().reducedMotion || reduceMotion();

  effect(() => {
    const current = input.scratch();
    if (current.open) input.retained.set(current);
    const open = current.open;
    const reduced = prefersReducedMotion();
    if (reduced) {
      if (open === motion.prevOpen && reduced === motion.prevReduced) return;
      motion.prevOpen = open;
      motion.prevReduced = reduced;
      motion.token += 1;
      input.exiting.set(false);
      input.slideY.set(0);
      input.present.set(open);
      return;
    }
    if (open === motion.prevOpen) {
      motion.prevReduced = reduced;
      return;
    }
    motion.prevOpen = open;
    motion.prevReduced = reduced;
    const token = ++motion.token;
    if (open) {
      input.exiting.set(false);
      if (!input.present()) input.slideY.set(SCRATCH_SHEET_MOTION.offsetPx);
      input.present.set(true);
      void input.slideY.timing(0, {
        duration: SCRATCH_SHEET_MOTION.enter.duration,
        easing: SCRATCH_SHEET_MOTION.enter.easing,
      });
      return;
    }
    if (current.phase === "hidden" && current.terminalId.length === 0) {
      input.exiting.set(false);
      input.slideY.set(SCRATCH_SLIDE_OFFSET_PX);
      input.present.set(false);
      return;
    }
    if (!input.present()) return;
    input.exiting.set(true);
    void input.slideY
      .timing(SCRATCH_SHEET_MOTION.offsetPx, {
        duration: SCRATCH_SHEET_MOTION.exit.duration,
        easing: SCRATCH_SHEET_MOTION.exit.easing,
      })
      .then(({ finished }) => {
        if (!finished || token !== motion.token || input.scratch().open) return;
        input.exiting.set(false);
        input.present.set(false);
        input.slideY.set(SCRATCH_SLIDE_OFFSET_PX);
      });
  });
}
