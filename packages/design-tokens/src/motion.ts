/**
 * Motion tokens (ADR-0010). Both shells share the same scale: web emits CSS variables + TS constants in `@sigo/design-tokens`,
 * and mobile emits `motion.generated.ts` for `ui/foundation/motionTokens.ts` to pick tiers by component semantics.
 *
 * Value shapes follow the W3C Design Tokens Community Group format (DTCG): duration = `duration` type
 * `{ value, unit: "ms" }`, easing = `cubicBezier` type `[x1, y1, x2, y2]`. Springs have no DTCG counterpart,
 * so they live separately in `MOTION_SPRING` (web motion only; mobile CSS transitions do not have physical springs).
 *
 * Guidelines (Motion official best practices, ADR-0010 rationale):
 * - No visible overshoot in transaction UIs -- easing y stays in [0, 1], spring overshoot <= 1% (enforced by `src/tokens.test.ts`).
 * - Small elements 150-300ms, large panels up to ~400ms; looping animations (skeleton pulse) use dedicated `pulse`.
 */

export interface Duration {
  readonly value: number;
  readonly unit: "ms";
}

export type CubicBezier = readonly [x1: number, y1: number, x2: number, y2: number];

const ms = (value: number): Duration => ({ value, unit: "ms" });

export const MOTION_DURATION: {
  readonly instant: Duration;
  readonly fast: Duration;
  readonly base: Duration;
  readonly moderate: Duration;
  readonly slow: Duration;
  readonly surface: Duration;
  readonly pulse: Duration;
} = {
  instant: ms(100),
  fast: ms(150),
  base: ms(200),
  moderate: ms(250),
  slow: ms(300),
  surface: ms(400),
  pulse: ms(2000),
} as const satisfies Readonly<Record<string, Duration>>;

export const MOTION_DURATION_USAGE: Readonly<Record<keyof typeof MOTION_DURATION, string>> = {
  instant: "Cross-fades the eye should barely notice (remote logo swap, hover tint).",
  fast: "Small fades and press feedback: content fade, popover content.",
  base: "Default for small elements: indicators, chevrons, expand/collapse of a row, label float.",
  moderate: "Toggles and segmented pills that slide across their track; sheet enter.",
  slow: "Larger in-page movement: panel slide, list item reorder.",
  surface: "Full surfaces (drawer, full-screen sheet). Upper bound for UI motion.",
  pulse: "One cycle of an infinite loop (skeleton breathing). Not for state changes.",
} as const satisfies Readonly<Record<keyof typeof MOTION_DURATION, string>>;

export const MOTION_EASING: {
  /** Element stays on screen and only changes state (same value as Tailwind default `ease-in-out`). */
  readonly standard: readonly [0.4, 0, 0.2, 1];
  /** Enter / expand: fast start, soft settle (same value as CSS `ease-out` and motion `"easeOut"`). */
  readonly enter: readonly [0, 0, 0.58, 1];
  /** Exit / collapse: slow start, fast exit (CSS `ease-in`). */
  readonly exit: readonly [0.42, 0, 1, 1];
  /** Emphasized enter: settles earlier than `enter`, for floating labels and sliders that must respond immediately. */
  readonly emphasized: readonly [0.22, 0.7, 0.24, 1];
  /** Looping pulse (raw Tailwind `animate-pulse` curve). */
  readonly pulse: readonly [0.4, 0, 0.6, 1];
} = {
  /** Element stays on screen and only changes state (same value as Tailwind default `ease-in-out`). */
  standard: [0.4, 0, 0.2, 1],
  /** Enter / expand: fast start, soft settle (same value as CSS `ease-out` and motion `"easeOut"`). */
  enter: [0, 0, 0.58, 1],
  /** Exit / collapse: slow start, fast exit (CSS `ease-in`). */
  exit: [0.42, 0, 1, 1],
  /** Emphasized enter: settles earlier than `enter`, for floating labels and sliders that must respond immediately. */
  emphasized: [0.22, 0.7, 0.24, 1],
  /** Looping pulse (raw Tailwind `animate-pulse` curve). */
  pulse: [0.4, 0, 0.6, 1],
} as const satisfies Readonly<Record<string, CubicBezier>>;

export const MOTION_EASING_USAGE: Readonly<Record<keyof typeof MOTION_EASING, string>> = {
  standard: "State change of an element that stays on screen (color, position within its track).",
  enter: "Elements appearing or expanding.",
  exit: "Elements leaving or collapsing.",
  emphasized:
    "Movement that must feel attached to the input: floating label, toggle thumb, side pill.",
  pulse: "Infinite loops only (skeleton).",
} as const satisfies Readonly<Record<keyof typeof MOTION_EASING, string>>;

export interface Spring {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
}

/** Physical spring presets for motion (web); interruptible slides (toggles, rails) use springs rather than duration + easing. */
export const MOTION_SPRING: {
  /** Damping ratio ~ 0.88, overshoot ~ 0.3% (imperceptible), settles in ~250ms -- corresponds to mobile `moderate` + `emphasized`. */
  readonly snappy: {
    readonly stiffness: 400;
    readonly damping: 35;
    readonly mass: 1;
  };
  /** Near-critically damped rail expansion (zeta ~ 0.91, ~0.08% overshoot, settles 288px in ~240ms). */
  readonly railEnter: {
    readonly stiffness: 1550;
    readonly damping: 72;
    readonly mass: 1;
  };
  /** Near-critically damped rail collapse (zeta ~ 0.90, ~0.14% overshoot, settles 288px in ~190ms). */
  readonly railExit: {
    readonly stiffness: 2600;
    readonly damping: 92;
    readonly mass: 1;
  };
} = {
  /** Damping ratio ~ 0.88, overshoot ~ 0.3% (imperceptible), settles in ~250ms -- corresponds to mobile `moderate` + `emphasized`. */
  snappy: { stiffness: 400, damping: 35, mass: 1 },
  /** Near-critically damped rail expansion (zeta ~ 0.91, ~0.08% overshoot, settles 288px in ~240ms). */
  railEnter: { stiffness: 1550, damping: 72, mass: 1 },
  /** Near-critically damped rail collapse (zeta ~ 0.90, ~0.14% overshoot, settles 288px in ~190ms). */
  railExit: { stiffness: 2600, damping: 92, mass: 1 },
} as const satisfies Readonly<Record<string, Spring>>;

export const MOTION_SPRING_USAGE: Readonly<Record<keyof typeof MOTION_SPRING, string>> = {
  snappy: "Interruptible slides on web: buy/sell pill, segmented indicator.",
  railEnter:
    "Workbench DeskShell sidebar and Files rail expansion (~240ms, zero visible overshoot).",
  railExit: "Workbench DeskShell sidebar and Files rail collapse (~185ms, faster than enter).",
} as const satisfies Readonly<Record<keyof typeof MOTION_SPRING, string>>;
