import { MotionGlobalConfig } from "motion/react";

/**
 * Snaps all motion animations to their end state in unit tests and unmounts `AnimatePresence` exits immediately
 * so assertions do not wait on animations. Intended only for `ui/testing/setup.ts`; also applies outside `MotionProvider`.
 */
export function skipAnimationsInTests(): void {
  MotionGlobalConfig.skipAnimations = true;
}

/** Temporarily toggle global animation skipping inside tests that verify multi-frame animation behavior. */
export function setSkipAnimationsInTests(skip: boolean): void {
  MotionGlobalConfig.skipAnimations = skip;
}
