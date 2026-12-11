/**
 * Single entrypoint for site-wide motion infrastructure (ADR-0010).
 *
 * Both shell and UI library must import from here; direct imports of `motion`, `motion/*`, or `framer-motion`
 * are blocked by `sigo/motion`. Version pinning lives here, while reduced motion, default transitions,
 * and test animation skipping are managed centrally by `MotionProvider` at the app root.
 *
 * - Use `m.*` (`motion/react-m` namespace, including LazyMotion-compatible `m.Reorder`);
 *   the full `motion` export is intentionally omitted because misusing it under `LazyMotion strict` throws at runtime.
 * - Use `transitions` / `presence` presets for enter/exit and transitions; durations, easings, and springs come only from `@sigo/design-tokens`.
 * - Not re-exported from `ui/index.ts` so pages without animations do not pull it into the initial bundle.
 */
export * as m from "motion/react-m";

export {
  animate,
  AnimatePresence,
  LayoutGroup,
  useAnimate,
  useIsPresent,
  useMotionValue,
  useMotionValueEvent,
  useReducedMotion,
  useSpring,
  useTransform,
} from "motion/react";

export type {
  AnimationPlaybackControls,
  MotionProps,
  TargetAndTransition,
  Transition,
  Variants,
} from "motion/react";

export { MotionProvider } from "./provider.tsx";
export { SlidingThumb, SlidingThumbGroup } from "./sliding-thumb.tsx";
export { defaultTransition, presence, transitions } from "./presets.ts";
export { motionDuration, motionEasing, motionSpring } from "./tokens.ts";
