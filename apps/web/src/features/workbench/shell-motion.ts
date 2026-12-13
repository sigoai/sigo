// Unified React-free dual-rail spring motion controller for DeskShell (left sidebar + right Files rail).
// Drives CSS custom properties/transforms and active CanvasStage frames in the same requestAnimationFrame tick
// so DOM chrome and the single WebGPU/WebGL2 canvas commit on the same vsync with zero per-frame React renders.
import { createPersistedStore } from "@sigo/state";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";
import { RightRailDrag } from "./shell-motion-drag.ts";
import {
  applyShellCss,
  buildSnapshot,
  clampFilesRailWidth,
  currentFrame,
  defaultNarrowViewport,
  defaultReducedMotion,
  makeRail,
  maxMainWidth,
  overlayActive,
  SETTLE_POSITION_EPS,
  snapshotChanged,
  stepRail,
} from "./shell-motion-physics.ts";
import {
  FILES_DEFAULT_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  type MutableRail,
  type ShellFrameGeometry,
  type ShellMotionOptions,
  type ShellMotionSnapshot,
  type ShellRailSide,
  type ShellStageObserver,
} from "./shell-motion-types.ts";

export { FILES_DEFAULT_WIDTH, SIDEBAR_DEFAULT_WIDTH };
export {
  FILES_FLING_CLOSE_VELOCITY,
  FILES_MAX_WIDTH,
  FILES_MIN_WIDTH,
  FILES_SNAP_CLOSE_WIDTH,
  MIN_STAGE_WIDTH_FOR_PUSH,
  NARROW_SHELL_MEDIA,
  type RailPhase,
  type RailState,
  type ShellFrameGeometry,
  type ShellMotionOptions,
  type ShellMotionSnapshot,
  type ShellRailSide,
  type ShellStageObserver,
} from "./shell-motion-types.ts";
export { clampFilesRailWidth, railChoreography, stepSpring } from "./shell-motion-physics.ts";

const filesWidth = createPersistedStore({
  key: { name: "sigo:files-rail-width", medium: "localStorage", retention: "device" },
  schema: z.number().finite().transform(clampFilesRailWidth),
  storage: localPreferenceStorage,
  defaultValue: FILES_DEFAULT_WIDTH,
  decode: Number,
  encode: String,
  register: true,
});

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
  readonly #drag: RightRailDrag;

  #shell: HTMLElement | null = null;
  #rafId = 0;
  #lastTimestamp = 0;
  #motionActive = false;
  #shellWidth = 0;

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
    this.#drag = new RightRailDrag({
      right: this.#right,
      leftPosition: () => this.#left.position,
      shellWidth: () => this.#shellWidth,
      narrow: () => this.#isNarrowViewport(),
      measure: () => this.#measureShell(),
      recomputeOverlay: () => this.#recomputeOverlay(),
      applyCss: () => this.#applyCssVariables(),
      syncFrame: () => this.#syncStagesFrame(),
      syncSnapshot: () => this.#syncSnapshotIfChanged(),
      schedule: () => this.#scheduleFrame(),
      settle: (rail) => this.#settleRailNow(rail),
      skipMotion: () => this.#shouldSkipMotion(),
      ensureMotion: (width) => this.#ensureMotionStarted(width),
      maxMainWidth: () => this.#maxMainWidth(),
      persistWidth: writeStoredFilesRailWidth,
    });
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
    this.#drag.start(clientX, timestamp);
  }

  /** Update right Files rail width directly from pointer movement (1:1 tracking with tactile rubber-band near close). */
  moveRightDrag(clientX: number, timestamp: number): void {
    this.#drag.move(clientX, timestamp);
  }

  /** Finish pointer drag-resize; returns whether the drag should snap the Files rail closed. */
  endRightDrag(cancelled = false): { readonly shouldClose: boolean; readonly width: number } {
    return this.#drag.end(cancelled);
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
    this.#right.overlay = overlayActive({
      narrow: this.#isNarrowViewport(),
      shellWidth: this.#shellWidth,
      leftOpen: this.#left.open,
      leftFullWidth: this.#left.fullWidth,
      rightFullWidth: this.#right.fullWidth,
    });
  }

  #maxMainWidth(): number {
    return maxMainWidth({
      shellWidth: this.#shellWidth,
      left: this.#left,
      right: this.#right,
    });
  }

  #currentFrame(): ShellFrameGeometry {
    return currentFrame({
      shellWidth: this.#shellWidth,
      left: this.#left,
      right: this.#right,
    });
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

  readonly #onFrame = (timestamp: number): void => {
    this.#rafId = 0;
    const dt = this.#lastTimestamp > 0 ? (timestamp - this.#lastTimestamp) / 1000 : 1 / 60;
    this.#lastTimestamp = timestamp;

    const leftMoving = stepRail(this.#left, dt);
    const rightMoving = stepRail(this.#right, dt);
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
    applyShellCss(this.#shell, { left: this.#left, right: this.#right });
  }

  #buildSnapshot(): ShellMotionSnapshot {
    return buildSnapshot(this.#left, this.#right);
  }

  #syncSnapshotIfChanged(): void {
    const next = this.#buildSnapshot();
    if (!snapshotChanged(this.#snapshot, next)) return;
    this.#snapshot = next;
    for (const listener of this.#listeners) listener();
  }
}
