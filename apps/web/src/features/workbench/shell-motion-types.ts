// Public types, constants, and persisted rail state shape for the DeskShell dual-rail motion controller.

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

export interface ShellMotionOptions {
  readonly leftOpen: boolean;
  readonly rightOpen: boolean;
  readonly rightWidth?: number | undefined;
  readonly skipAnimations?: boolean | undefined;
  readonly isReducedMotion?: (() => boolean) | undefined;
  readonly isNarrowViewport?: (() => boolean) | undefined;
}

/** Mutable spring state of one rail inside the controller. */
export interface MutableRail {
  open: boolean;
  phase: RailPhase;
  position: number;
  velocity: number;
  target: number;
  fullWidth: number;
  dragging: boolean;
  overlay: boolean;
}
