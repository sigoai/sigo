export { DeskMainStage } from "./DeskMainStage.tsx";
export type { DeskMainStageProps } from "./DeskMainStage.tsx";
export { DefaultSidebarSpaces, DeskRightRailHost } from "./DeskShellDefaults.tsx";
export type { DeskRightRailHostProps } from "./DeskShellDefaults.tsx";
export { DeskSidebarDrawer } from "./DeskSidebarDrawer.tsx";
export type { DeskSidebarDrawerProps } from "./DeskSidebarDrawer.tsx";
export { DeskStateCoreLostView } from "./DeskStateCoreLostView.tsx";
export type { CoreLostPhase, DeskStateCoreLostViewProps } from "./DeskStateCoreLostView.tsx";
export { DeskStateEmptyWorkView } from "./DeskStateEmptyWorkView.tsx";
export type { DeskStateEmptyWorkViewProps, EmptyWorkKind } from "./DeskStateEmptyWorkView.tsx";
export {
  DeskTitleBar,
  FULLSCREEN_LEADING_INSET,
  TRAFFIC_LIGHT_LEADING_INSET,
} from "./DeskTitleBar.tsx";
export type { DeskTitleBarProps } from "./DeskTitleBar.tsx";
export {
  clampRightRailWidth,
  DEFAULT_RIGHT_RAIL_WIDTH,
  MAX_RIGHT_RAIL_WIDTH,
  MIN_RIGHT_RAIL_WIDTH,
  MIN_STAGE_WIDTH_FOR_PUSH,
  OVERLAY_RAIL_MIN_WIDTH,
  OVERLAY_RAIL_VIEWPORT_MARGIN,
  resolveNarrowWindowLayout,
  RIGHT_RAIL_INLINE_BREAKPOINT,
  SIDEBAR_AUTO_COLLAPSE_BREAKPOINT,
  SIDEBAR_OPEN_WIDTH,
} from "./narrow-window.ts";
export type {
  NarrowWindowInput,
  NarrowWindowLayout,
  RightRailPresentation,
  SidebarPresentation,
} from "./narrow-window.ts";
export { SettingsPlaceholderDialog } from "./SettingsPlaceholderDialog.tsx";
export type { SettingsPlaceholderDialogProps } from "./SettingsPlaceholderDialog.tsx";
export type {
  DeskShellChromeContext,
  DeskShellMainStageSlots,
  DeskShellOverlaySlots,
  DeskShellRightRailSlot,
  DeskShellSidebarSlots,
  DeskShellSlots,
  DeskShellTitleBarSlots,
  MainStageMode,
} from "./slots.ts";
