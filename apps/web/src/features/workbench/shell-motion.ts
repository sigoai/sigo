// Unified React-free dual-rail spring motion controller for DeskShell (left sidebar + contextual Right rail).
// Drives CSS custom properties/transforms and active CanvasStage frames in the same requestAnimationFrame tick
// so DOM chrome and the single WebGPU/WebGL2 canvas commit on the same vsync with zero per-frame React renders.
import { RightRailDrag } from "./shell-motion-drag.ts";
import { ShellMotionObservers } from "./shell-motion-observers.ts";
import {
  applyShellCss,
  buildSnapshot,
  clampRightRailWidth,
  currentFrame,
  defaultNarrowViewport,
  defaultReducedMotion,
  effectiveRightWidth,
  makeRail,
  maxMainWidth,
  overlayActive,
  SETTLE_POSITION_EPS,
  stepRail,
} from "./shell-motion-physics.ts";
import { readStoredRightRailWidth, writeStoredRightRailWidth } from "./shell-motion-storage.ts";
import {
  NARROW_SHELL_MAX_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  type ActiveRightRailProfile,
  type MutableRail,
  type RightRailProfile,
  type ShellFrameGeometry,
  type ShellMotionOptions,
  type ShellMotionSnapshot,
  type ShellRailSide,
  type ShellStageObserver,
} from "./shell-motion-types.ts";

export {
  MIN_STAGE_WIDTH_FOR_PUSH,
  NARROW_SHELL_MAX_WIDTH,
  NARROW_SHELL_MEDIA,
  OVERLAY_LEFT_CLEARANCE_PX,
  OVERLAY_MIN_WIDTH_PX,
  RIGHT_RAIL_FLING_CLOSE_VELOCITY,
  RIGHT_RAIL_PROFILES,
  RIGHT_RAIL_SNAP_CLOSE_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  type ActiveRightRailProfile,
  type RailPhase,
  type RailState,
  type RightRailProfile,
  type RightRailProfileSpec,
  type ShellFrameGeometry,
  type ShellMotionOptions,
  type ShellMotionSnapshot,
  type ShellRailSide,
  type ShellStageObserver,
} from "./shell-motion-types.ts";
export { clampRightRailWidth, railChoreography, stepSpring } from "./shell-motion-physics.ts";
export { readStoredRightRailWidth, writeStoredRightRailWidth } from "./shell-motion-storage.ts";

/**
 * Dual-rail spring motion controller mounted once per DeskShell.
 * Manages left sidebar and multi-profile contextual Right rail animations, pointer/keyboard resizing
 * with velocity handoff, automatic narrow-desktop overlay fallback, and synchronous CanvasStage commits.
 */
export class ShellMotionController {
  readonly #left: MutableRail;
  readonly #right: MutableRail;
  readonly #skipAnimations: boolean;
  readonly #isReducedMotion: () => boolean;
  readonly #isNarrowViewport: () => boolean;
  readonly #profileWidths: Partial<Record<ActiveRightRailProfile, number>> = {};
  readonly #drag: RightRailDrag;
  readonly #observers: ShellMotionObservers;

  #rightProfile: RightRailProfile;
  #narrow = false;
  #shell: HTMLElement | null = null;
  #rafId = 0;
  #lastTimestamp = 0;
  #shellWidth = 0;

  constructor(options: ShellMotionOptions) {
    this.#skipAnimations = options.skipAnimations ?? false;
    this.#isReducedMotion = options.isReducedMotion ?? defaultReducedMotion;
    this.#isNarrowViewport = options.isNarrowViewport ?? defaultNarrowViewport;
    this.#rightProfile = options.rightProfile ?? "files";
    this.#left = makeRail(options.leftOpen, SIDEBAR_DEFAULT_WIDTH);
    if (this.#rightProfile === "none") {
      this.#right = makeRail(false, 0);
    } else {
      const initialWidth = clampRightRailWidth(
        this.#rightProfile,
        options.rightWidth ?? readStoredRightRailWidth(this.#rightProfile),
      );
      if (options.rightWidth !== undefined) {
        this.#profileWidths[this.#rightProfile] = initialWidth;
      }
      this.#right = makeRail(options.rightOpen, initialWidth);
    }
    this.#recomputeOverlay();
    this.#observers = new ShellMotionObservers(this.#buildSnapshot());
    this.snapshotStore = this.#observers.snapshotStore;
    this.#drag = new RightRailDrag({
      right: this.#right,
      rightProfile: () => this.#rightProfile,
      leftPosition: () => this.#left.position,
      shellWidth: () => this.#shellWidth,
      narrow: () => this.#isNarrowLayout(),
      measure: () => this.#measureShell(),
      recomputeOverlay: () => this.#recomputeOverlay(),
      effectiveRightWidth: () => this.#effectiveRightWidth(),
      applyCss: () => this.#applyCssVariables(),
      syncFrame: () => this.#syncStagesFrame(),
      syncSnapshot: () => this.#syncSnapshotIfChanged(),
      schedule: () => this.#scheduleFrame(),
      settle: (rail) => this.#settleRailNow(rail),
      skipMotion: () => this.#shouldSkipMotion("right"),
      ensureMotion: (width) => this.#ensureMotionStarted(width),
      maxMainWidth: () => this.#maxMainWidth(),
      persistWidth: (profile, width) => {
        this.#profileWidths[profile] = width;
        writeStoredRightRailWidth(profile, width);
      },
    });
  }

  readonly snapshotStore: ShellMotionObservers["snapshotStore"];

  /** Attach the DeskShell root element and write initial CSS custom properties synchronously. */
  attach(shell: HTMLElement | null): void {
    this.#shell = shell;
    if (!shell) return;
    this.#measureShell();
    this.#recomputeOverlay();
    this.#syncRightEffectiveWidth();
    this.#applyCssVariables();
    this.#syncSnapshotIfChanged();
  }

  /** Re-evaluate viewport width and overlay threshold (call on window resize). */
  handleViewportChange(): void {
    this.#measureShell();
    const prevOverlay = this.#right.overlay;
    const prevNarrow = this.#narrow;
    const prevRightPosition = this.#right.position;
    const prevRightTarget = this.#right.target;
    this.#recomputeOverlay();
    this.#syncRightEffectiveWidth();
    if (
      this.#narrow &&
      (this.#left.dragging || this.#left.phase === "expanding" || this.#left.phase === "collapsing")
    ) {
      this.#left.dragging = false;
      this.#settleRailNow(this.#left);
    }
    if (this.#narrow && this.#right.dragging) {
      this.endRightDrag(true);
    }
    this.#applyCssVariables();
    if (
      prevOverlay !== this.#right.overlay ||
      prevRightPosition !== this.#right.position ||
      prevRightTarget !== this.#right.target
    ) {
      this.#observers.notifyFrameListeners(this.#currentFrame());
    }
    if (prevOverlay !== this.#right.overlay || prevNarrow !== this.#narrow) {
      this.#syncSnapshotIfChanged();
    }
  }

  /** Register an active CanvasStage to receive synchronous same-frame geometry updates. */
  registerStage(stage: ShellStageObserver): () => void {
    return this.#observers.registerStage(
      stage,
      () => this.#maxMainWidth(),
      () => this.#currentFrame(),
    );
  }

  /** Subscribe to discrete phase/drag/overlay snapshots (exposed to React via snapshotStore). */
  subscribe = (listener: () => void): (() => void) => this.#observers.subscribe(listener);

  /** Subscribe to per-frame geometry ticks (used by Peek/Scratch to track live rail edges without React re-renders). */
  subscribeFrame(listener: (frame: ShellFrameGeometry) => void): () => void {
    return this.#observers.subscribeFrame(listener);
  }

  getSnapshot = (): ShellMotionSnapshot => this.#observers.getSnapshot();

  /** Current live frame geometry (zero DOM reads during active motion). */
  getCurrentFrame(): ShellFrameGeometry {
    return this.#currentFrame();
  }

  /**
   * Switch the active right-rail profile (`files`, `bot-home`, or `none`).
   * Changing profiles snaps immediately to the destination profile's open state and width (never sliding
   * an unrelated surface across the incoming route); staying on the same profile animates via `setOpen`.
   */
  setRightProfile(profile: RightRailProfile, open: boolean, width?: number): void {
    if (profile === this.#rightProfile) {
      if (profile === "none") return;
      this.setOpen("right", open);
      return;
    }

    this.#rightProfile = profile;
    const nextOpen = profile !== "none" && open;
    const nextFullWidth =
      profile === "none"
        ? 0
        : clampRightRailWidth(
            profile,
            width ?? this.#profileWidths[profile] ?? readStoredRightRailWidth(profile),
          );
    if (profile !== "none" && width !== undefined) {
      this.#profileWidths[profile] = nextFullWidth;
    }

    this.#right.open = nextOpen;
    this.#right.dragging = false;
    this.#right.fullWidth = nextFullWidth;
    this.#measureShell();
    this.#recomputeOverlay();
    const nextTarget = nextOpen ? this.#effectiveRightWidth() : 0;
    this.#right.target = nextTarget;
    this.#right.position = nextTarget;
    this.#right.velocity = 0;
    this.#right.phase = nextOpen ? "expanded" : "collapsed";

    if (this.#isAnyMoving()) {
      this.#ensureMotionStarted(this.#maxMainWidth());
      this.#applyCssVariables();
      this.#syncStagesFrame();
    } else if (this.#observers.motionActive) {
      this.#finishMotion();
    } else {
      this.#applyCssVariables();
      this.#observers.notifyFrameListeners(this.#currentFrame());
    }
    this.#syncSnapshotIfChanged();
  }

  /** Update target open state for left sidebar or active right rail; preserves velocity when interrupted mid-flight. */
  setOpen(side: ShellRailSide, open: boolean): void {
    if (side === "right" && this.#rightProfile === "none") return;
    const rail = side === "left" ? this.#left : this.#right;
    if (rail.open === open && !rail.dragging) return;

    rail.open = open;
    rail.dragging = false;

    this.#measureShell();
    this.#recomputeOverlay();
    rail.target = open ? (side === "right" ? this.#effectiveRightWidth() : rail.fullWidth) : 0;
    if (side === "left") {
      this.#syncRightEffectiveWidth();
    }

    if (
      this.#shouldSkipMotion(side) ||
      Math.abs(rail.position - rail.target) <= SETTLE_POSITION_EPS
    ) {
      this.#settleRailNow(rail);
      return;
    }

    rail.phase = open ? "expanding" : "collapsing";
    this.#startMotionPass();
  }

  /** Resize the active right rail via keyboard separator controls and persist the new width for its profile. */
  resizeRightByKeyboard(nextWidth: number): number {
    if (this.#rightProfile === "none" || this.#isNarrowLayout() || !this.#right.open) {
      return this.#right.fullWidth;
    }
    this.#measureShell();
    const clamped = clampRightRailWidth(this.#rightProfile, nextWidth);
    this.#right.fullWidth = clamped;
    this.#profileWidths[this.#rightProfile] = clamped;
    writeStoredRightRailWidth(this.#rightProfile, clamped);
    this.#recomputeOverlay();
    const target = this.#effectiveRightWidth();
    this.#right.target = target;
    if (
      this.#shouldSkipMotion("right") ||
      Math.abs(this.#right.position - target) <= SETTLE_POSITION_EPS
    ) {
      this.#settleRailNow(this.#right);
      return clamped;
    }
    this.#right.phase = target >= this.#right.position ? "expanding" : "collapsing";
    this.#startMotionPass();
    return clamped;
  }

  /** Begin pointer drag-resize on the right rail left edge; pre-allocates backing store for full drag range. */
  startRightDrag(clientX: number, timestamp: number): void {
    this.#drag.start(clientX, timestamp);
  }

  /** Update right rail width directly from pointer movement (1:1 tracking with tactile rubber-band near close). */
  moveRightDrag(clientX: number, timestamp: number): void {
    this.#drag.move(clientX, timestamp);
  }

  /** Finish pointer drag-resize; returns whether the drag should snap the right rail closed. */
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
    this.#observers.clear();
    this.#shell = null;
  }

  #startMotionPass(): void {
    this.#ensureMotionStarted(this.#maxMainWidth());
    this.#applyCssVariables();
    this.#syncStagesFrame();
    this.#syncSnapshotIfChanged();
    this.#scheduleFrame();
  }

  #isNarrowLayout(): boolean {
    return (
      this.#isNarrowViewport() ||
      (this.#shellWidth > 0 && this.#shellWidth <= NARROW_SHELL_MAX_WIDTH)
    );
  }

  #effectiveRightWidth(): number {
    return effectiveRightWidth(this.#right.fullWidth, this.#right.overlay, this.#shellWidth);
  }

  #syncRightEffectiveWidth(): void {
    if (this.#right.dragging) return;
    const nextTarget = this.#right.open ? this.#effectiveRightWidth() : 0;
    this.#right.target = nextTarget;
    if (this.#right.phase === "expanded") {
      this.#right.position = nextTarget;
    } else if (this.#right.phase === "expanding" && this.#right.position > nextTarget) {
      this.#right.position = nextTarget;
    }
  }

  #shouldSkipMotion(side: ShellRailSide): boolean {
    return (
      this.#skipAnimations || this.#isReducedMotion() || (side === "left" && this.#isNarrowLayout())
    );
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
    this.#narrow = this.#isNarrowLayout();
    this.#right.overlay = overlayActive({
      profile: this.#rightProfile,
      narrow: this.#narrow,
      shellWidth: this.#shellWidth,
      leftOpen: this.#left.open,
      leftFullWidth: this.#left.fullWidth,
      rightFullWidth: this.#right.fullWidth,
    });
  }

  #maxMainWidth(): number {
    return maxMainWidth({ shellWidth: this.#shellWidth, left: this.#left, right: this.#right });
  }

  #currentFrame(): ShellFrameGeometry {
    return currentFrame({ shellWidth: this.#shellWidth, left: this.#left, right: this.#right });
  }

  #ensureMotionStarted(maxMainWidthPx: number): void {
    this.#observers.ensureMotionStarted(maxMainWidthPx, () => this.#currentFrame());
  }

  #settleRailNow(rail: MutableRail): void {
    rail.position = rail.target;
    rail.velocity = 0;
    rail.phase = rail.open ? "expanded" : "collapsed";
    this.#applyCssVariables();
    if (!this.#isAnyMoving() && this.#observers.motionActive) {
      this.#finishMotion();
    } else {
      this.#observers.notifyFrameListeners(this.#currentFrame());
    }
    this.#syncSnapshotIfChanged();
  }

  #syncStagesFrame(): void {
    this.#observers.syncStagesFrame(this.#shellWidth, this.#currentFrame());
  }

  #finishMotion(): void {
    this.pause();
    this.#observers.endMotion(() => this.#applyCssVariables(), this.#currentFrame());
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
    applyShellCss(this.#shell, {
      left: this.#left,
      right: this.#right,
      rightEffectiveWidth: this.#effectiveRightWidth(),
    });
  }

  #buildSnapshot(): ShellMotionSnapshot {
    return buildSnapshot({
      left: this.#left,
      right: this.#right,
      rightProfile: this.#rightProfile,
      narrow: this.#narrow,
    });
  }

  #syncSnapshotIfChanged(): void {
    this.#observers.syncSnapshotIfChanged(this.#buildSnapshot());
  }
}
