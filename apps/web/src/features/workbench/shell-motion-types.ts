import type { ActiveRightRailProfile, RightRailProfile } from "@sigo/commands";

// Public types, constants, and right-rail profile specs for the DeskShell dual-rail motion controller.

// oxlint-disable-next-line sigo/derive-from-schema -- DeskShell rail side is unrelated to layout MovePaneZone.
export type ShellRailSide = "left" | "right";
export type RailPhase = "expanded" | "collapsing" | "collapsed" | "expanding";
export type { ActiveRightRailProfile, RightRailProfile };

export interface RightRailProfileSpec {
  readonly id: ActiveRightRailProfile;
  readonly defaultWidth: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  readonly resizeLabel: string;
  readonly storageKey: string;
}

export const SIDEBAR_DEFAULT_WIDTH = 264;
export const RIGHT_RAIL_SNAP_CLOSE_WIDTH = 140;
export const RIGHT_RAIL_FLING_CLOSE_VELOCITY = 500;
export const MIN_STAGE_WIDTH_FOR_PUSH = 360;
export const NARROW_SHELL_MAX_WIDTH = 720;
export const NARROW_SHELL_MEDIA = "(max-width: 720px)";
export const OVERLAY_MIN_WIDTH_PX = 240;
export const OVERLAY_LEFT_CLEARANCE_PX = 48;

export const FILES_RAIL_WIDTH_KEY = "sigo:files-rail-width";
export const BOT_HOME_RAIL_WIDTH_KEY = "sigo:bot-home-rail-width";

export const RIGHT_RAIL_PROFILES: Readonly<Record<ActiveRightRailProfile, RightRailProfileSpec>> = {
  files: {
    id: "files",
    defaultWidth: 288,
    minWidth: 220,
    maxWidth: 480,
    resizeLabel: "Resize files panel",
    storageKey: FILES_RAIL_WIDTH_KEY,
  },
  "bot-home": {
    id: "bot-home",
    defaultWidth: 340,
    minWidth: 280,
    maxWidth: 480,
    resizeLabel: "Resize Bot home panel",
    storageKey: BOT_HOME_RAIL_WIDTH_KEY,
  },
};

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
  readonly rightProfile: RightRailProfile;
  readonly narrow: boolean;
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
  readonly rightProfile?: RightRailProfile | undefined;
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
