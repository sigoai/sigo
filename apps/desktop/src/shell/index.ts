export { DeskMainStage } from "./DeskMainStage.tsx";
export type { DeskMainStageProps } from "./DeskMainStage.tsx";
export { DeskRightRailHost } from "./DeskRightRailHost.tsx";
export type { DeskRightRailHostProps } from "./DeskRightRailHost.tsx";
export { DeskSidebarDrawer } from "./DeskSidebarDrawer.tsx";
export type { DeskSidebarDrawerProps } from "./DeskSidebarDrawer.tsx";
export { DeskSidebarToggle, resolveLeadInset, resolveTabInset } from "./DeskSidebarToggle.tsx";
export { DeskStateCoreLostView, resolveCoreLostPhase } from "./DeskStateCoreLostView.tsx";
export type { CoreLostPhase, DeskStateCoreLostViewProps } from "./DeskStateCoreLostView.tsx";
export { DeskStateEmptyWorkView } from "./DeskStateEmptyWorkView.tsx";
export type { DeskStateEmptyWorkViewProps, EmptyWorkKind } from "./DeskStateEmptyWorkView.tsx";
export {
  CARD_GAP,
  MIN_STAGE_WIDTH_FOR_PUSH,
  PANES_TOP,
  resolveNarrowWindowLayout,
  resolveWorkArea,
  RIGHT_RAIL_INLINE_BREAKPOINT,
  RIGHT_RAIL_WIDTH,
  SIDEBAR_AUTO_COLLAPSE_BREAKPOINT,
  SIDEBAR_OPEN_WIDTH,
  resolveBarLine,
  TAB_STRIP_HEIGHT,
  TITLE_ROW_HEIGHT,
} from "./narrow-window.ts";
export type {
  NarrowWindowInput,
  NarrowWindowLayout,
  RightRailPresentation,
  SidebarPresentation,
} from "./narrow-window.ts";
export { DEFAULT_SIDEBAR_CHROME, nativeShellChromeActions } from "./shell-chrome.ts";
export type { ShellChromeActions } from "./shell-chrome.ts";
export type {
  DeskShellChromeContext,
  DeskShellMainStageSlots,
  DeskShellOverlaySlots,
  DeskShellRightRailSlot,
  DeskShellSlots,
  MainStageMode,
} from "./slots.ts";
export { openSearch } from "./open-search.ts";
