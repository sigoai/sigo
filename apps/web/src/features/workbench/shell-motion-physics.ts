import { MOTION_SPRING, type Spring } from "@sigo/design-tokens";

import {
  MIN_STAGE_WIDTH_FOR_PUSH,
  NARROW_SHELL_MEDIA,
  OVERLAY_LEFT_CLEARANCE_PX,
  OVERLAY_MIN_WIDTH_PX,
  RIGHT_RAIL_PROFILES,
  type ActiveRightRailProfile,
  type MutableRail,
  type RightRailProfile,
  type ShellFrameGeometry,
  type ShellMotionSnapshot,
  type ShellRailSide,
} from "./shell-motion-types.ts";

// React-free math and DOM projection for the DeskShell dual-rail spring motion controller:
// spring integration, rail choreography, drag rubber-banding, and same-frame CSS/canvas geometry.

const REDUCED_MOTION_MEDIA = "(prefers-reduced-motion: reduce)";

const MAX_FRAME_DT = 0.032;
const PHYSICS_SUBSTEP = 0.004;
export const SETTLE_POSITION_EPS = 0.25;
const SETTLE_VELOCITY_EPS = 4;
const PARALLAX_ENTER_PX = 12;
const PARALLAX_EXIT_PX = 10;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function smoothstep(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

/** Clamp persisted or dragged right-rail width into the active profile's supported range. */
export function clampRightRailWidth(profile: ActiveRightRailProfile, width: number): number {
  const { minWidth, maxWidth } = RIGHT_RAIL_PROFILES[profile];
  return Math.round(clamp(width, minWidth, maxWidth));
}

/**
 * Asymmetric opacity and parallax choreography for a rail at normalized open progress `p` (0..1):
 * - Enter: delays content fade-in past the narrow slit (p: 0.12..0.78) with subtle slide-in parallax.
 * - Exit: fades content rapidly in the first 45% of collapse (p: 1.0..0.55) so text never visibly clips against the edge.
 */
export function railChoreography(
  progress: number,
  opening: boolean,
  side: ShellRailSide,
  dragging: boolean,
): { readonly opacity: number; readonly shiftPx: number } {
  const p = clamp01(progress);
  if (dragging) {
    return { opacity: p >= 0.45 ? 1 : smoothstep(p / 0.45), shiftPx: 0 };
  }
  const direction = side === "left" ? -1 : 1;
  if (opening) {
    return {
      opacity: smoothstep((p - 0.12) / 0.66),
      shiftPx: direction * (1 - p) * PARALLAX_ENTER_PX,
    };
  }
  return {
    opacity: smoothstep((p - 0.55) / 0.45),
    shiftPx: direction * (1 - p) * PARALLAX_EXIT_PX,
  };
}

/** Step one spring axis forward by `dt` seconds using fixed sub-steps for refresh-rate independence. */
export function stepSpring(
  state: { position: number; velocity: number; readonly target: number },
  dt: number,
  config: Spring,
): boolean {
  let remaining = Math.min(Math.max(dt, 0), MAX_FRAME_DT);
  while (remaining > 0) {
    const step = Math.min(remaining, PHYSICS_SUBSTEP);
    const acceleration =
      (-config.stiffness * (state.position - state.target) - config.damping * state.velocity) /
      config.mass;
    state.velocity += acceleration * step;
    state.position += state.velocity * step;
    remaining -= step;
  }
  if (
    Math.abs(state.position - state.target) <= SETTLE_POSITION_EPS &&
    Math.abs(state.velocity) <= SETTLE_VELOCITY_EPS
  ) {
    state.position = state.target;
    state.velocity = 0;
    return true;
  }
  return false;
}

/** Step one rail's spring when it is mid-flight; returns whether it is still moving. */
export function stepRail(rail: MutableRail, dt: number): boolean {
  if (rail.phase !== "expanding" && rail.phase !== "collapsing") return false;
  const config = rail.open ? MOTION_SPRING.railEnter : MOTION_SPRING.railExit;
  if (stepSpring(rail, dt, config)) {
    rail.phase = rail.open ? "expanded" : "collapsed";
    return false;
  }
  return true;
}

export function defaultReducedMotion(): boolean {
  return (
    typeof window !== "undefined" && (window.matchMedia?.(REDUCED_MOTION_MEDIA).matches ?? false)
  );
}

export function defaultNarrowViewport(): boolean {
  return (
    typeof window !== "undefined" && (window.matchMedia?.(NARROW_SHELL_MEDIA).matches ?? false)
  );
}

export function makeRail(open: boolean, fullWidth: number): MutableRail {
  return {
    open,
    phase: open ? "expanded" : "collapsed",
    position: open ? fullWidth : 0,
    velocity: 0,
    target: open ? fullWidth : 0,
    fullWidth,
    dragging: false,
    overlay: false,
  };
}

/** Width while dragging: hard clamp above the profile minimum, rubber-band resistance below it. */
export function dragRailWidth(rawWidth: number, minWidth: number, maxAllowed: number): number {
  if (rawWidth >= minWidth) return Math.min(rawWidth, maxAllowed);
  if (rawWidth <= 0) return 0;
  return Math.max(0, minWidth - (minWidth - rawWidth) * 0.85);
}

/** Upper bound for a drag at the current overlay/push state and active right-rail profile. */
export function dragMaxWidth(input: {
  readonly profile: ActiveRightRailProfile;
  readonly overlay: boolean;
  readonly shellWidth: number;
  readonly leftPosition: number;
}): number {
  const { minWidth, maxWidth } = RIGHT_RAIL_PROFILES[input.profile];
  if (input.overlay) {
    return Math.min(maxWidth, Math.max(minWidth, input.shellWidth - OVERLAY_LEFT_CLEARANCE_PX));
  }
  return Math.min(
    maxWidth,
    Math.max(minWidth, input.shellWidth - input.leftPosition - MIN_STAGE_WIDTH_FOR_PUSH),
  );
}

/** Exponentially smoothed pointer velocity in px/s while dragging. */
export function dragVelocity(previous: number, lastX: number, clientX: number, dtMs: number) {
  if (dtMs <= 0) return previous;
  const instantVelocity = ((lastX - clientX) / dtMs) * 1000;
  return previous * 0.4 + instantVelocity * 0.6;
}

export function shouldSnapClosed(input: {
  readonly cancelled: boolean;
  readonly velocity: number;
  readonly position: number;
  readonly snapWidth: number;
  readonly flingVelocity: number;
}): boolean {
  return (
    !input.cancelled && (input.velocity < -input.flingVelocity || input.position < input.snapWidth)
  );
}

/** Effective rendered width of the right rail, accounting for narrow/overlay left clearance. */
export function effectiveRightWidth(
  fullWidth: number,
  overlay: boolean,
  shellWidth: number,
): number {
  if (fullWidth <= 0) return 0;
  if (!overlay || shellWidth <= 0) return fullWidth;
  return Math.min(
    fullWidth,
    Math.max(OVERLAY_MIN_WIDTH_PX, shellWidth - OVERLAY_LEFT_CLEARANCE_PX),
  );
}

/** Narrow and narrow-desktop fallback: the right rail overlays on narrow viewports or when pushing the stage below its minimum. */
export function overlayActive(input: {
  readonly profile: RightRailProfile;
  readonly narrow: boolean;
  readonly shellWidth: number;
  readonly leftOpen: boolean;
  readonly leftFullWidth: number;
  readonly rightFullWidth: number;
}): boolean {
  if (input.profile === "none") return false;
  if (input.narrow) return true;
  if (input.shellWidth <= 0) return false;
  const leftReserved = input.leftOpen ? input.leftFullWidth : 0;
  return input.shellWidth - leftReserved - input.rightFullWidth < MIN_STAGE_WIDTH_FOR_PUSH;
}

export function maxMainWidth(input: {
  readonly shellWidth: number;
  readonly left: MutableRail;
  readonly right: MutableRail;
}): number {
  if (input.shellWidth <= 0) return 0;
  const minLeft = Math.min(input.left.position, input.left.target);
  const minRight = input.right.overlay ? 0 : Math.min(input.right.position, input.right.target);
  return Math.max(0, input.shellWidth - minLeft - minRight);
}

export function currentFrame(input: {
  readonly shellWidth: number;
  readonly left: MutableRail;
  readonly right: MutableRail;
}): ShellFrameGeometry {
  const leftWidth = Math.max(0, input.left.position);
  const rightVisualWidth = Math.max(0, input.right.position);
  const rightLayoutWidth = input.right.overlay ? 0 : rightVisualWidth;
  return {
    leftWidth,
    rightLayoutWidth,
    rightVisualWidth,
    shellWidth: input.shellWidth,
    mainWidth: Math.max(0, input.shellWidth - leftWidth - rightLayoutWidth),
    overlay: input.right.overlay,
  };
}

/** Write the CSS custom properties that place both rails for one frame. */
export function applyShellCss(
  shell: HTMLElement | null,
  input: {
    readonly left: MutableRail;
    readonly right: MutableRail;
    readonly rightEffectiveWidth: number;
  },
): void {
  if (!shell) return;
  const { left, right, rightEffectiveWidth } = input;
  const leftPos = Math.max(0, left.position);
  const rightPos = Math.max(0, right.position);
  const leftProgress = left.fullWidth > 0 ? clamp01(leftPos / left.fullWidth) : 0;
  const rightProgress = rightEffectiveWidth > 0 ? clamp01(rightPos / rightEffectiveWidth) : 0;
  const rightLayoutWidth = right.overlay ? 0 : rightPos;
  const rightLayoutProgress = right.overlay ? 0 : rightProgress;

  const leftChoreo = railChoreography(leftProgress, left.open, "left", left.dragging);
  const rightChoreo = railChoreography(rightProgress, right.open, "right", right.dragging);

  const style = shell.style;
  style.setProperty("--shell-left", `${leftPos.toFixed(2)}px`);
  style.setProperty("--shell-right", `${rightLayoutWidth.toFixed(2)}px`);
  style.setProperty("--shell-right-width", `${rightEffectiveWidth}px`);
  style.setProperty("--shell-right-visual", `${rightPos.toFixed(2)}px`);
  // The Toaster mounts outside the shell; it reads the rail width from the root to keep clear of an open rail.
  shell.ownerDocument.documentElement.style.setProperty(
    "--shell-right-visual",
    `${rightPos.toFixed(2)}px`,
  );
  style.setProperty("--shell-left-progress", leftProgress.toFixed(4));
  style.setProperty("--shell-right-progress", rightProgress.toFixed(4));
  style.setProperty("--shell-right-layout-progress", rightLayoutProgress.toFixed(4));
  style.setProperty("--shell-sidebar-opacity", leftChoreo.opacity.toFixed(4));
  style.setProperty("--shell-sidebar-shift", `${leftChoreo.shiftPx.toFixed(2)}px`);
  style.setProperty("--shell-right-opacity", rightChoreo.opacity.toFixed(4));
  style.setProperty("--shell-right-shift", `${rightChoreo.shiftPx.toFixed(2)}px`);
}

export function buildSnapshot(input: {
  readonly left: MutableRail;
  readonly right: MutableRail;
  readonly rightProfile: RightRailProfile;
  readonly narrow: boolean;
}): ShellMotionSnapshot {
  const { left, right, rightProfile, narrow } = input;
  const animating =
    left.phase === "expanding" ||
    left.phase === "collapsing" ||
    right.phase === "expanding" ||
    right.phase === "collapsing";
  const dragging = left.dragging || right.dragging;
  return {
    left: railState(left),
    right: railState(right),
    rightProfile,
    narrow,
    animating,
    dragging,
  };
}

function railState(rail: MutableRail) {
  return {
    open: rail.open,
    phase: rail.phase,
    width: rail.position,
    fullWidth: rail.fullWidth,
    dragging: rail.dragging,
    overlay: rail.overlay,
  };
}

export function snapshotChanged(prev: ShellMotionSnapshot, next: ShellMotionSnapshot): boolean {
  return (
    prev.animating !== next.animating ||
    prev.dragging !== next.dragging ||
    prev.narrow !== next.narrow ||
    prev.rightProfile !== next.rightProfile ||
    prev.left.open !== next.left.open ||
    prev.left.phase !== next.left.phase ||
    prev.left.dragging !== next.left.dragging ||
    prev.right.open !== next.right.open ||
    prev.right.phase !== next.right.phase ||
    prev.right.fullWidth !== next.right.fullWidth ||
    prev.right.dragging !== next.right.dragging ||
    prev.right.overlay !== next.right.overlay
  );
}
