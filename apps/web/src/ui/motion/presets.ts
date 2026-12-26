/**
 * Motion presets: call sites use `<m.div {...presence.fade} />` or `transition={transitions.enter}`
 * instead of literal durations, easings, or springs (blocked by `sigo/motion`). All values derive from `./tokens.ts`.
 *
 * Conventions (ADR-0010): enter uses `enter` easing, exit is shorter with `exit` easing; interruptible motion uses springs;
 * translation and scale amplitudes stay small, and under system "Reduce Motion" only opacity changes remain.
 */
import type { MotionProps, Transition } from "motion/react";

import { motionDuration, motionEasing, motionSpring } from "./tokens.ts";

export const transitions = {
  /** Quick state change or subtle indicator fade (hover grip, overlay opacity). */
  fast: { duration: motionDuration.fast, ease: motionEasing.standard },
  /** Element stays on screen and only changes state. Default for MotionProvider. */
  standard: { duration: motionDuration.base, ease: motionEasing.standard },
  /** Appear or expand. */
  enter: { duration: motionDuration.base, ease: motionEasing.enter },
  /** Leave or collapse: shorter than enter so it does not hold the user back. */
  exit: { duration: motionDuration.fast, ease: motionEasing.exit },
  /** Larger layout travel (FLIP pane rearrange and rollback). */
  slow: { duration: motionDuration.slow, ease: motionEasing.standard },
  /** Full panel (drawer, full-page switch). Upper bound for UI motion. */
  surface: { duration: motionDuration.surface, ease: motionEasing.enter },
  /** Responsive tracking motion: slider, segmented indicator bar. */
  emphasized: { duration: motionDuration.moderate, ease: motionEasing.emphasized },
  /** Interruptible motion (layoutId indicator, toggle switch). */
  spring: { type: "spring", ...motionSpring.snappy },
  /** A panel beside the page opens; it can be turned around at any moment. */
  railEnter: { type: "spring", ...motionSpring.railEnter },
  /** The same panel closes, faster than it opened. */
  railExit: { type: "spring", ...motionSpring.railExit },
} as const satisfies Record<string, Transition>;

export const defaultTransition: Transition = transitions.standard;

type PresencePreset = Required<Pick<MotionProps, "initial" | "animate" | "exit">>;

/** Enter/exit preset bundles for `AnimatePresence`; offsets are in px and kept intentionally small. */
export const presence = {
  fade: {
    initial: { opacity: 0 },
    animate: { opacity: 1, transition: transitions.enter },
    exit: { opacity: 0, transition: transitions.exit },
  },
  /** List items, banners, hints: subtle upward rise on enter. */
  rise: {
    initial: { opacity: 0, y: 4 },
    animate: { opacity: 1, y: 0, transition: transitions.enter },
    exit: { opacity: 0, y: 4, transition: transitions.exit },
  },
  /** Floating small panel: scale up from 96% on enter. */
  scale: {
    initial: { opacity: 0, scale: 0.96 },
    animate: { opacity: 1, scale: 1, transition: transitions.enter },
    exit: { opacity: 0, scale: 0.96, transition: transitions.exit },
  },
  /** Inline expand/collapse; container requires `overflow-hidden`. */
  collapse: {
    initial: { opacity: 0, height: 0 },
    animate: { opacity: 1, height: "auto", transition: transitions.enter },
    exit: { opacity: 0, height: 0, transition: transitions.exit },
  },
} as const satisfies Record<string, PresencePreset>;
