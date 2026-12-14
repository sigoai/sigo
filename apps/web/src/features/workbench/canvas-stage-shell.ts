import { relayout } from "./canvas-stage-layout.ts";
import type { StageState } from "./canvas-stage-model.ts";
// Zero-reflow shell motion (ADR-0010 Addendum): while the sidebar animates or a workbench panel is
// dragged, record this stage's horizontal inset, pre-allocate the backing canvas width, and report PTY
// grids once when the motion settles. No DOM layout reads on sync frames.
import type { ShellFrameGeometry } from "./shell-motion.ts";

/**
 * Enter zero-reflow shell motion mode (called by ShellMotionController on frame 0):
 * skips hidden background stages, records this stage's exact horizontal inset relative to the shell main area
 * (preserving standalone `.workbench` padding and banner-adjusted height),
 * pre-allocates the backing canvas to `maxMainWidth`, and defers PTY resize until settled.
 */
export function beginShellMotion(
  state: StageState,
  maxMainWidth: number,
  frame: ShellFrameGeometry,
): void {
  if (state.disposed) return;
  state.shellMotionActive = true;
  const hidden =
    !state.active ||
    state.size.width <= 0 ||
    state.element.closest('[data-layer-hidden], [data-scene-role="hidden"]') !== null;
  state.shellMotionSkipped = hidden;
  if (hidden) return;
  state.shellHorizontalInset = Math.max(0, frame.mainWidth - state.size.width);
  state.shellMaxWidth = Math.max(maxMainWidth - state.shellHorizontalInset, state.size.width);
}

/** Monotonically raise the pre-allocated surface width when a mid-flight reversal expands the target stage. */
export function ensureShellMaxWidth(state: StageState, maxMainWidth: number): void {
  if (state.disposed || !state.shellMotionActive || state.shellMotionSkipped) return;
  const candidate = Math.max(0, maxMainWidth - state.shellHorizontalInset);
  if (candidate > state.shellMaxWidth) {
    state.shellMaxWidth = candidate;
  }
}

/**
 * Synchronously commit one shell animation/drag frame in the same rAF tick as DOM transforms.
 * Performs zero DOM layout reads (title bars are laid out by the renderer from structured content) and updates the GPU canvas immediately.
 */
export function syncShellFrame(state: StageState, frame: ShellFrameGeometry): void {
  if (state.disposed || !state.shellMotionActive || state.shellMotionSkipped) return;
  const width = Math.max(0, frame.mainWidth - state.shellHorizontalInset);
  if (width <= 0 && state.size.height <= 0) return;
  state.size = { width, height: state.size.height };
  relayout(state, false);
}

/** Exit shell motion mode and settle exact DOM + PTY grid once. */
export function endShellMotion(state: StageState): void {
  if (state.disposed || !state.shellMotionActive) return;
  const wasSkipped = state.shellMotionSkipped;
  state.shellMotionActive = false;
  state.shellMotionSkipped = false;
  state.shellMaxWidth = 0;
  state.shellHorizontalInset = 0;
  if (state.active && (!wasSkipped || state.size.width > 0)) relayout(state, true);
}
