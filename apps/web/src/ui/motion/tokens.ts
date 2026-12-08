/**
 * Motion token projection: converts durations from design-tokens milliseconds into seconds for motion's
 * `transition.duration`, while reusing easing and spring values directly.
 *
 * `tokens.test.ts` asserts this stays in sync with `@sigo/design-tokens`; edit tokens at the source only.
 */
import type { Duration } from "@sigo/design-tokens";
import { MOTION_DURATION, MOTION_EASING, MOTION_SPRING } from "@sigo/design-tokens";

const toSeconds = ({ value }: Duration) => value / 1000;

export const motionDuration = {
  instant: toSeconds(MOTION_DURATION.instant),
  fast: toSeconds(MOTION_DURATION.fast),
  base: toSeconds(MOTION_DURATION.base),
  moderate: toSeconds(MOTION_DURATION.moderate),
  slow: toSeconds(MOTION_DURATION.slow),
  surface: toSeconds(MOTION_DURATION.surface),
  pulse: toSeconds(MOTION_DURATION.pulse),
} as const;

export const motionEasing = MOTION_EASING;

export const motionSpring = MOTION_SPRING;
