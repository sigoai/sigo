// Unified React-free dual-rail spring motion controller for DeskShell (left sidebar + right Files rail).
// Drives CSS custom properties/transforms and active CanvasStage frames in the same requestAnimationFrame tick
// so DOM chrome and the single WebGPU/WebGL2 canvas commit on the same vsync with zero per-frame React renders.
import { MOTION_SPRING, type Spring } from "@sigo/design-tokens";
import { createPersistedStore } from "@sigo/state";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

// oxlint-disable-next-line sigo/derive-from-schema -- DeskShell rail side is unrelated to layout MovePaneZone.
export type ShellRailSide = "left" | "right";
export type RailPhase = "expanded" | "collapsing" | "collapsed" | "expanding";

export const SIDEBAR_DEFAULT_WIDTH = 264;
export const FILES_DEFAULT_WIDTH = 288;
export const FILES_MIN_WIDTH = 220;
export const FILES_MAX_WIDTH = 480;
export const FILES_SNAP_CLOSE_WIDTH = 140;
export const FILES_FLING_CLOSE_VELOCITY = 500;
export const MIN_STAGE_WIDTH_FOR_PUSH = 360;
export const NARROW_SHELL_MEDIA = "(max-width: 720px)";

const REDUCED_MOTION_MEDIA = "(prefers-reduced-motion: reduce)";
const OVERLAY_LEFT_CLEARANCE_PX = 64;

const MAX_FRAME_DT = 0.032;
const PHYSICS_SUBSTEP = 0.004;
const SETTLE_POSITION_EPS = 0.25;
const SETTLE_VELOCITY_EPS = 4;
const PARALLAX_ENTER_PX = 12;
const PARALLAX_EXIT_PX = 10;

const filesWidth = createPersistedStore({
  key: { name: "sigo:files-rail-width", medium: "localStorage", retention: "device" },
  schema: z.number().finite().transform(clampFilesRailWidth),
  storage: localPreferenceStorage,
  defaultValue: FILES_DEFAULT_WIDTH,
  decode: Number,
  encode: String,
  register: true,
});

export interface RailState {
  readonly open: boolean;
  readonly phase: RailPhase;
  readonly width: number;
  readonly fullWidth: number;
  readonly dragging: boolean;
  readonly overlay: boolean;
}

export interface ShellMotionSnapshot {
  readonly left: RailState;
  readonly right: RailState;
  readonly animating: boolean;
  readonly dragging: boolean;
}

export interface ShellFrameGeometry {
  readonly leftWidth: number;
  readonly rightLayoutWidth: number;
  readonly rightVisualWidth: number;
  readonly shellWidth: number;
  readonly mainWidth: number;
  readonly overlay: boolean;
}

/** Observer implemented by CanvasStage to lock rendering to the controller's rAF tick. */
export interface ShellStageObserver {
  beginShellMotion(maxMainWidth: number, frame: ShellFrameGeometry): void;
  ensureShellMaxWidth(maxMainWidth: number): void;
  syncShellFrame(frame: ShellFrameGeometry): void;
  endShellMotion(): void;
}

interface MutableRail {
  open: boolean;
  phase: RailPhase;
  position: number;
  velocity: number;
  target: number;
  fullWidth: number;
  dragging: boolean;
  overlay: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function smoothstep(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

/** Clamp persisted or dragged Files rail width into the supported range. */
export function clampFilesRailWidth(width: number): number {
  return Math.round(clamp(width, FILES_MIN_WIDTH, FILES_MAX_WIDTH));
}

/** Read the device preference when a shell controller is created. */
export function readStoredFilesRailWidth(): number {
  return filesWidth.getState();
}

/** Persist the settled width after an explicit resize. */
export function writeStoredFilesRailWidth(width: number): void {
  try {
    filesWidth.setState(width);
  } catch {
    // The current shell already owns its live width.
  }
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

function defaultReducedMotion(): boolean {
  return (
    typeof window !== "undefined" && (window.matchMedia?.(REDUCED_MOTION_MEDIA).matches ?? false)
  );
}

function defaultNarrowViewport(): boolean {
  return (
    typeof window !== "undefined" && (window.matchMedia?.(NARROW_SHELL_MEDIA).matches ?? false)
  );
}

function makeRail(open: boolean, fullWidth: number): MutableRail {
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

export interface ShellMotionOptions {
  readonly leftOpen: boolean;
  readonly rightOpen: boolean;
  readonly rightWidth?: number | undefined;
  readonly skipAnimations?: boolean | undefined;
  readonly isReducedMotion?: (() => boolean) | undefined;
  readonly isNarrowViewport?: (() => boolean) | undefined;
}

/**
 * Dual-rail spring motion controller mounted once per DeskShell.
 * Manages left sidebar and right Files rail animations, pointer/keyboard resizing with velocity handoff,
 * automatic narrow-desktop overlay fallback, and synchronous CanvasStage frame commits.
 */
export class ShellMotionController {
  readonly #left: MutableRail;
  readonly #right: MutableRail;
  readonly #skipAnimations: boolean;
  readonly #isReducedMotion: () => boolean;
  readonly #isNarrowViewport: () => boolean;

  #shell: HTMLElement | null = null;
  #rafId = 0;
  #lastTimestamp = 0;
  #motionActive = false;
  #shellWidth = 0;

  #dragStartX = 0;
  #dragStartWidth = 0;
  #dragLastX = 0;
  #dragLastTime = 0;
  #dragVelocityPxPerSec = 0;

  readonly #stages = new Set<ShellStageObserver>();
  readonly #listeners = new Set<() => void>();
  readonly #frameListeners = new Set<(frame: ShellFrameGeometry) => void>();
  #snapshot: ShellMotionSnapshot;

  constructor(options: ShellMotionOptions) {
    this.#skipAnimations = options.skipAnimations ?? false;
    this.#isReducedMotion = options.isReducedMotion ?? defaultReducedMotion;
    this.#isNarrowViewport = options.isNarrowViewport ?? defaultNarrowViewport;
    this.#left = makeRail(options.leftOpen, SIDEBAR_DEFAULT_WIDTH);
    this.#right = makeRail(
      options.rightOpen,
      clampFilesRailWidth(options.rightWidth ?? readStoredFilesRailWidth()),
    );
    this.#snapshot = this.#buildSnapshot();
  }

  /** Attach the DeskShell root element and write initial CSS custom properties synchronously. */
  attach(shell: HTMLElement | null): void {
    this.#shell = shell;
    if (!shell) return;
    this.#measureShell();
    this.#recomputeOverlay();
    this.#applyCssVariables();
    this.#syncSnapshotIfChanged();
  }

  /** Re-evaluate viewport width and overlay threshold (call on window resize). */
  handleViewportChange(): void {
    this.#measureShell();
    const prevOverlay = this.#right.overlay;
    this.#recomputeOverlay();
    if (this.#isNarrowViewport() && this.#isAnyMoving()) {
      this.#settleAllImmediately();
      return;
    }
    this.#applyCssVariables();
    if (prevOverlay !== this.#right.overlay) {
      this.#syncSnapshotIfChanged();
    }
  }

  /** Register an active CanvasStage to receive synchronous same-frame geometry updates. */
  registerStage(stage: ShellStageObserver): () => void {
    this.#stages.add(stage);
    if (this.#motionActive) {
      const frame = this.#currentFrame();
      stage.beginShellMotion(this.#maxMainWidth(), frame);
      stage.syncShellFrame(frame);
    }
    return () => {
      this.#stages.delete(stage);
    };
  }

  /** Subscribe to discrete phase/drag/overlay snapshots (exposed to React via snapshotStore). */
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** Subscribe to per-frame geometry ticks (used by FilePeek to track live rail edges without React re-renders). */
  subscribeFrame(listener: (frame: ShellFrameGeometry) => void): () => void {
    this.#frameListeners.add(listener);
    return () => {
      this.#frameListeners.delete(listener);
    };
  }

  getSnapshot = (): ShellMotionSnapshot => this.#snapshot;

  readonly snapshotStore = {
    getState: this.getSnapshot,
    getInitialState: this.getSnapshot,
    subscribe: (listener: (next: ShellMotionSnapshot, previous: ShellMotionSnapshot) => void) => {
      let previous = this.#snapshot;
      return this.subscribe(() => {
        const next = this.#snapshot;
        const before = previous;
        previous = next;
        listener(next, before);
      });
    },
  };

  /** Current live frame geometry (zero DOM reads during active motion). */
  getCurrentFrame(): ShellFrameGeometry {
    return this.#currentFrame();
  }

  /** Update target open state for left sidebar or right Files rail; preserves velocity when interrupted mid-flight. */
  setOpen(side: ShellRailSide, open: boolean): void {
    const rail = side === "left" ? this.#left : this.#right;
    if (rail.open === open && !rail.dragging) return;

    rail.open = open;
    rail.dragging = false;
    rail.target = open ? rail.fullWidth : 0;

    this.#measureShell();
    this.#recomputeOverlay();

    if (this.#shouldSkipMotion() || Math.abs(rail.position - rail.target) <= SETTLE_POSITION_EPS) {
      this.#settleRailNow(rail);
      return;
    }

    rail.phase = open ? "expanding" : "collapsing";
    this.#ensureMotionStarted(this.#maxMainWidth());
    this.#applyCssVariables();
    this.#syncStagesFrame();
    this.#syncSnapshotIfChanged();
    this.#scheduleFrame();
  }

  /** Resize right Files rail via keyboard separator controls and persist the new width. */
  resizeRightByKeyboard(nextWidth: number): number {
    if (!this.#right.open) return this.#right.fullWidth;
    this.#measureShell();
    const clamped = clampFilesRailWidth(nextWidth);
    this.#right.fullWidth = clamped;
    this.#right.target = clamped;
    writeStoredFilesRailWidth(clamped);
    this.#recomputeOverlay();
    if (
      this.#shouldSkipMotion() ||
      Math.abs(this.#right.position - clamped) <= SETTLE_POSITION_EPS
    ) {
      this.#settleRailNow(this.#right);
      return clamped;
    }
    this.#right.phase = clamped >= this.#right.position ? "expanding" : "collapsing";
    this.#ensureMotionStarted(this.#maxMainWidth());
    this.#applyCssVariables();
    this.#syncStagesFrame();
    this.#syncSnapshotIfChanged();
    this.#scheduleFrame();
    return clamped;
  }

  /** Begin pointer drag-resize on the right Files rail left edge; pre-allocates backing store for full drag range. */
  startRightDrag(clientX: number, timestamp: number): void {
    if (this.#isNarrowViewport() || !this.#right.open) return;
    this.#measureShell();
    this.#right.dragging = true;
    this.#right.velocity = 0;
    this.#right.phase = "expanded";
    this.#dragStartX = clientX;
    this.#dragStartWidth = this.#right.position;
    this.#dragLastX = clientX;
    this.#dragLastTime = timestamp;
    this.#dragVelocityPxPerSec = 0;
    // Pre-allocate for the widest possible drag outcome (pulling the right rail all the way shut to 0px).
    const maxDragMainWidth = Math.max(0, this.#shellWidth - this.#left.position);
    this.#ensureMotionStarted(maxDragMainWidth);
    this.#applyCssVariables();
    this.#syncStagesFrame();
    this.#syncSnapshotIfChanged();
  }

  /** Update right Files rail width directly from pointer movement (1:1 tracking with tactile rubber-band near close). */
  moveRightDrag(clientX: number, timestamp: number): void {
    if (!this.#right.dragging) return;
    const rawWidth = this.#dragStartWidth + (this.#dragStartX - clientX);
    const maxAllowed = this.#right.overlay
      ? Math.min(
          FILES_MAX_WIDTH,
          Math.max(FILES_MIN_WIDTH, this.#shellWidth - OVERLAY_LEFT_CLEARANCE_PX),
        )
      : Math.min(
          FILES_MAX_WIDTH,
          Math.max(
            FILES_MIN_WIDTH,
            this.#shellWidth - this.#left.position - MIN_STAGE_WIDTH_FOR_PUSH,
          ),
        );
    const nextWidth =
      rawWidth >= FILES_MIN_WIDTH
        ? Math.min(rawWidth, maxAllowed)
        : rawWidth <= 0
          ? 0
          : Math.max(0, FILES_MIN_WIDTH - (FILES_MIN_WIDTH - rawWidth) * 0.85);

    const dtMs = timestamp - this.#dragLastTime;
    if (dtMs > 0) {
      const instantVelocity = ((this.#dragLastX - clientX) / dtMs) * 1000;
      this.#dragVelocityPxPerSec = this.#dragVelocityPxPerSec * 0.4 + instantVelocity * 0.6;
      this.#dragLastX = clientX;
      this.#dragLastTime = timestamp;
    }

    const prevOverlay = this.#right.overlay;
    const prevFullWidth = this.#right.fullWidth;
    this.#right.position = nextWidth;
    if (nextWidth >= FILES_MIN_WIDTH) {
      this.#right.fullWidth = clampFilesRailWidth(nextWidth);
    }
    this.#recomputeOverlay();
    this.#applyCssVariables();
    this.#syncStagesFrame();
    if (prevOverlay !== this.#right.overlay || prevFullWidth !== this.#right.fullWidth) {
      this.#syncSnapshotIfChanged();
    }
  }

  /** Finish pointer drag-resize; returns whether the drag should snap the Files rail closed. */
  endRightDrag(cancelled = false): { readonly shouldClose: boolean; readonly width: number } {
    if (!this.#right.dragging) {
      return { shouldClose: false, width: this.#right.fullWidth };
    }
    this.#right.dragging = false;
    const shouldClose =
      !cancelled &&
      (this.#dragVelocityPxPerSec < -FILES_FLING_CLOSE_VELOCITY ||
        this.#right.position < FILES_SNAP_CLOSE_WIDTH);

    if (shouldClose) {
      this.#right.velocity = Math.min(this.#dragVelocityPxPerSec, -200);
      this.#right.open = false;
      this.#right.target = 0;
      if (this.#shouldSkipMotion() || this.#right.position <= SETTLE_POSITION_EPS) {
        this.#settleRailNow(this.#right);
        return { shouldClose: true, width: this.#right.fullWidth };
      }
      this.#right.phase = "collapsing";
      this.#ensureMotionStarted(this.#maxMainWidth());
      this.#applyCssVariables();
      this.#syncStagesFrame();
      this.#syncSnapshotIfChanged();
      this.#scheduleFrame();
      return { shouldClose: true, width: this.#right.fullWidth };
    }

    const finalWidth = clampFilesRailWidth(this.#right.position);
    this.#right.fullWidth = finalWidth;
    this.#right.target = finalWidth;
    writeStoredFilesRailWidth(finalWidth);

    if (
      this.#shouldSkipMotion() ||
      Math.abs(this.#right.position - finalWidth) <= SETTLE_POSITION_EPS
    ) {
      this.#settleRailNow(this.#right);
      return { shouldClose: false, width: finalWidth };
    }

    this.#right.velocity = this.#dragVelocityPxPerSec * 0.5;
    this.#right.phase = "expanding";
    this.#applyCssVariables();
    this.#syncStagesFrame();
    this.#syncSnapshotIfChanged();
    this.#scheduleFrame();
    return { shouldClose: false, width: finalWidth };
  }

  /** Cancel any in-flight rAF loop (idempotent under React StrictMode double-invoke). */
  pause(): void {
    if (this.#rafId) {
      window.cancelAnimationFrame(this.#rafId);
      this.#rafId = 0;
    }
    this.#lastTimestamp = 0;
  }

  /** Permanently detach listeners and cancel animation frames (for non-React callers / tests). */
  dispose(): void {
    this.pause();
    this.#stages.clear();
    this.#listeners.clear();
    this.#frameListeners.clear();
    this.#shell = null;
  }

  #shouldSkipMotion(): boolean {
    return this.#skipAnimations || this.#isReducedMotion() || this.#isNarrowViewport();
  }

  #isAnyMoving(): boolean {
    return (
      this.#left.dragging ||
      this.#right.dragging ||
      this.#left.phase === "expanding" ||
      this.#left.phase === "collapsing" ||
      this.#right.phase === "expanding" ||
      this.#right.phase === "collapsing"
    );
  }

  #measureShell(): void {
    const width = this.#shell?.getBoundingClientRect().width ?? 0;
    if (width > 0) this.#shellWidth = width;
  }

  #recomputeOverlay(): void {
    if (this.#isNarrowViewport() || this.#shellWidth <= 0) {
      this.#right.overlay = false;
      return;
    }
    const leftReserved = this.#left.open ? this.#left.fullWidth : 0;
    this.#right.overlay =
      this.#shellWidth - leftReserved - this.#right.fullWidth < MIN_STAGE_WIDTH_FOR_PUSH;
  }

  #maxMainWidth(): number {
    if (this.#shellWidth <= 0) return 0;
    const minLeft = Math.min(this.#left.position, this.#left.target);
    const minRight = this.#right.overlay ? 0 : Math.min(this.#right.position, this.#right.target);
    return Math.max(0, this.#shellWidth - minLeft - minRight);
  }

  #currentFrame(): ShellFrameGeometry {
    const leftWidth = Math.max(0, this.#left.position);
    const rightVisualWidth = Math.max(0, this.#right.position);
    const rightLayoutWidth = this.#right.overlay ? 0 : rightVisualWidth;
    return {
      leftWidth,
      rightLayoutWidth,
      rightVisualWidth,
      shellWidth: this.#shellWidth,
      mainWidth: Math.max(0, this.#shellWidth - leftWidth - rightLayoutWidth),
      overlay: this.#right.overlay,
    };
  }

  #ensureMotionStarted(maxMainWidth: number): void {
    if (!this.#motionActive) {
      this.#motionActive = true;
      const frame = this.#currentFrame();
      for (const stage of this.#stages) {
        stage.beginShellMotion(maxMainWidth, frame);
      }
      return;
    }
    for (const stage of this.#stages) {
      stage.ensureShellMaxWidth(maxMainWidth);
    }
  }

  #settleRailNow(rail: MutableRail): void {
    rail.position = rail.target;
    rail.velocity = 0;
    rail.phase = rail.open ? "expanded" : "collapsed";
    this.#applyCssVariables();
    if (!this.#isAnyMoving() && this.#motionActive) {
      this.#finishMotion();
    } else {
      this.#notifyFrameListeners();
    }
    this.#syncSnapshotIfChanged();
  }

  #settleAllImmediately(): void {
    for (const rail of [this.#left, this.#right]) {
      rail.dragging = false;
      rail.position = rail.target;
      rail.velocity = 0;
      rail.phase = rail.open ? "expanded" : "collapsed";
    }
    this.#finishMotion();
    this.#syncSnapshotIfChanged();
  }

  #syncStagesFrame(): void {
    const frame = this.#currentFrame();
    if (this.#shellWidth > 0) {
      for (const stage of this.#stages) {
        stage.syncShellFrame(frame);
      }
    }
    this.#notifyFrameListeners(frame);
  }

  #notifyFrameListeners(frame = this.#currentFrame()): void {
    for (const listener of this.#frameListeners) listener(frame);
  }

  #finishMotion(): void {
    this.pause();
    if (!this.#motionActive) return;
    this.#motionActive = false;
    this.#applyCssVariables();
    this.#notifyFrameListeners();
    for (const stage of this.#stages) {
      stage.endShellMotion();
    }
  }

  #scheduleFrame(resetTimestamp = true): void {
    if (this.#rafId) return;
    if (resetTimestamp) this.#lastTimestamp = 0;
    this.#rafId = window.requestAnimationFrame(this.#onFrame);
  }

  #stepRail(rail: MutableRail, dt: number): boolean {
    if (rail.phase !== "expanding" && rail.phase !== "collapsing") return false;
    const config = rail.open ? MOTION_SPRING.railEnter : MOTION_SPRING.railExit;
    if (stepSpring(rail, dt, config)) {
      rail.phase = rail.open ? "expanded" : "collapsed";
      return false;
    }
    return true;
  }

  readonly #onFrame = (timestamp: number): void => {
    this.#rafId = 0;
    const dt = this.#lastTimestamp > 0 ? (timestamp - this.#lastTimestamp) / 1000 : 1 / 60;
    this.#lastTimestamp = timestamp;

    const leftMoving = this.#stepRail(this.#left, dt);
    const rightMoving = this.#stepRail(this.#right, dt);
    const stillMoving = this.#left.dragging || this.#right.dragging || leftMoving || rightMoving;

    this.#applyCssVariables();
    this.#syncStagesFrame();

    if (stillMoving) {
      this.#scheduleFrame(false);
    } else {
      this.#finishMotion();
    }
    this.#syncSnapshotIfChanged();
  };

  #applyCssVariables(): void {
    const shell = this.#shell;
    if (!shell) return;
    const leftPos = Math.max(0, this.#left.position);
    const rightPos = Math.max(0, this.#right.position);
    const leftProgress = this.#left.fullWidth > 0 ? clamp01(leftPos / this.#left.fullWidth) : 0;
    const rightProgress = this.#right.fullWidth > 0 ? clamp01(rightPos / this.#right.fullWidth) : 0;
    const rightLayoutWidth = this.#right.overlay ? 0 : rightPos;
    const rightLayoutProgress = this.#right.overlay ? 0 : rightProgress;

    const leftChoreo = railChoreography(leftProgress, this.#left.open, "left", this.#left.dragging);
    const rightChoreo = railChoreography(
      rightProgress,
      this.#right.open,
      "right",
      this.#right.dragging,
    );

    const style = shell.style;
    style.setProperty("--shell-left", `${leftPos.toFixed(2)}px`);
    style.setProperty("--shell-right", `${rightLayoutWidth.toFixed(2)}px`);
    style.setProperty("--shell-files-width", `${this.#right.fullWidth}px`);
    style.setProperty("--shell-files-visual", `${rightPos.toFixed(2)}px`);
    style.setProperty("--shell-left-progress", leftProgress.toFixed(4));
    style.setProperty("--shell-right-progress", rightProgress.toFixed(4));
    style.setProperty("--shell-right-layout-progress", rightLayoutProgress.toFixed(4));
    style.setProperty("--shell-sidebar-opacity", leftChoreo.opacity.toFixed(4));
    style.setProperty("--shell-sidebar-shift", `${leftChoreo.shiftPx.toFixed(2)}px`);
    style.setProperty("--shell-files-opacity", rightChoreo.opacity.toFixed(4));
    style.setProperty("--shell-files-shift", `${rightChoreo.shiftPx.toFixed(2)}px`);
  }

  #buildSnapshot(): ShellMotionSnapshot {
    const animating =
      this.#left.phase === "expanding" ||
      this.#left.phase === "collapsing" ||
      this.#right.phase === "expanding" ||
      this.#right.phase === "collapsing";
    const dragging = this.#left.dragging || this.#right.dragging;
    return {
      left: {
        open: this.#left.open,
        phase: this.#left.phase,
        width: this.#left.position,
        fullWidth: this.#left.fullWidth,
        dragging: this.#left.dragging,
        overlay: this.#left.overlay,
      },
      right: {
        open: this.#right.open,
        phase: this.#right.phase,
        width: this.#right.position,
        fullWidth: this.#right.fullWidth,
        dragging: this.#right.dragging,
        overlay: this.#right.overlay,
      },
      animating,
      dragging,
    };
  }

  #syncSnapshotIfChanged(): void {
    const next = this.#buildSnapshot();
    const prev = this.#snapshot;
    if (
      prev.animating === next.animating &&
      prev.dragging === next.dragging &&
      prev.left.open === next.left.open &&
      prev.left.phase === next.left.phase &&
      prev.left.dragging === next.left.dragging &&
      prev.right.open === next.right.open &&
      prev.right.phase === next.right.phase &&
      prev.right.fullWidth === next.right.fullWidth &&
      prev.right.dragging === next.right.dragging &&
      prev.right.overlay === next.right.overlay
    ) {
      return;
    }
    this.#snapshot = next;
    for (const listener of this.#listeners) listener();
  }
}
