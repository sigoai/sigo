import type { Accessor, JSX } from "nsh";

import type { RightRailPresentation, SidebarPresentation } from "./narrow-window.ts";

/**
 * Slot contracts for the persistent `DeskShell` (SIGO-1104).
 *
 * Stage 4 and Stage 5 parallel tickets plug into their designated slot without modifying the
 * shell skeleton or colliding on shared files:
 *
 * | Slot / File                                       | Owner Ticket |
 * | ------------------------------------------------- | ------------ |
 * | `sidebar.spaces`, `sidebar.inbox`                 | `SIGO-1105`  |
 * | `sidebar.bots`, `sidebar.explainers`, `sidebar.footer` | `SIGO-1106` |
 * | `titleBar.leading`, `titleBar.tabs`, `titleBar.trailing` | `SIGO-1107` |
 * | `mainStage.workbench` (`PaneChrome` inside `SplitTree`) | `SIGO-1118` |
 * | `mainStage.workbench` (Chat view inside pane)     | `SIGO-1108`  |
 * | `sidebar.search`, `overlays.commandPalette`       | `SIGO-1109`  |
 * | `overlays.peek`, `overlays.newTerminal`, `overlays.worktreePicker`, `overlays.scratchSheet`, `overlays.toasts` | `SIGO-1111` |
 * | `rightRail.content` (`DeskFiles`, `FilePeek`)     | `SIGO-1112`  |
 * | `overlays.settingsDialog` (native 960x680 Settings) | `SIGO-1119` / `SIGO-1120` |
 */

export type MainStageMode = "workbench" | "emptyWork" | "coreLost" | "webSurface";

export interface DeskShellChromeContext {
  readonly fullScreen: Accessor<boolean>;
  readonly sidebarMode: Accessor<SidebarPresentation>;
  readonly rightRailMode: Accessor<RightRailPresentation>;
  readonly activeSpaceName: Accessor<string>;
  readonly activeStageMode: Accessor<MainStageMode>;
  readonly onToggleSidebar: () => void;
  readonly onToggleRightRail: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenSearch: () => void;
  readonly onNewTerminal: () => void;
}

export interface DeskShellTitleBarSlots {
  /** Leading chip shown next to the sidebar toggle when the sidebar is collapsed (Space letter tile + name). */
  readonly leading?: (ctx: DeskShellChromeContext) => JSX.Element;
  /** Center tab strip and Create trigger (`SIGO-1107`). */
  readonly tabs?: (ctx: DeskShellChromeContext) => JSX.Element;
  /** Trailing indicators (observer presence, directory sync, Files rail toggle; `SIGO-1107` / `SIGO-1112`). */
  readonly trailing?: (ctx: DeskShellChromeContext) => JSX.Element;
}

export interface DeskShellSidebarSlots {
  /** Search button with `Cmd+K` hint (`SIGO-1109`). */
  readonly search?: (ctx: DeskShellChromeContext) => JSX.Element;
  /** Bots section (`SIGO-1106`). */
  readonly bots?: (ctx: DeskShellChromeContext) => JSX.Element;
  /** Spaces and Computers section (`SIGO-1105`). */
  readonly spaces?: (ctx: DeskShellChromeContext) => JSX.Element;
  /** Unified cross-computer Inbox section (`SIGO-1105`). */
  readonly inbox?: (ctx: DeskShellChromeContext) => JSX.Element;
  /** Conditional Explainers entry (`SIGO-1106`). */
  readonly explainers?: (ctx: DeskShellChromeContext) => JSX.Element;
  /** Auth-aware sidebar footer (`Workspaces` / `Add phone` / `Settings`; `SIGO-1106`). */
  readonly footer?: (ctx: DeskShellChromeContext) => JSX.Element;
}

export interface DeskShellMainStageSlots {
  /** Persistent flat pane workbench (`SplitTree`, `SIGO-1117` / `SIGO-1118`). Hidden, never unmounted. */
  readonly workbench?: (props: { readonly hidden: Accessor<boolean> }) => JSX.Element;
  /** Empty workbench surface (`DeskStateEmptyWork`: `noTerminals` | `noCore`). */
  readonly emptyWork?: () => JSX.Element;
  /** Disconnected local core / transport banner (`DeskStateCoreLost`). */
  readonly coreLost?: () => JSX.Element;
  /** Resident pre-warmed Web surface (`sigo.webview`). Hidden, never unmounted. */
  readonly webSurface?: (props: { readonly active: Accessor<boolean> }) => JSX.Element;
}

export interface DeskShellRightRailSlot {
  /** Right rail content (`DeskFiles`, `SIGO-1112`), rendered inline or as overlay per Decision 0159. */
  readonly content?: (props: {
    readonly mode: Accessor<"inline" | "overlay">;
    readonly onClose: () => void;
  }) => JSX.Element;
}

export interface DeskShellOverlaySlots {
  /** Peek slot (`TerminalPeek` / `ExplainerPeek` / `FilePeek`; `SIGO-1111` / `SIGO-1112`). */
  readonly peek?: () => JSX.Element;
  /** Command palette overlay (`SIGO-1109`). */
  readonly commandPalette?: () => JSX.Element;
  /** New terminal modal (`SIGO-1111`). */
  readonly newTerminal?: () => JSX.Element;
  /** Worktree picker overlay (`SIGO-1111`). */
  readonly worktreePicker?: () => JSX.Element;
  /** Scratch sheet overlay (`SIGO-1111`). */
  readonly scratchSheet?: () => JSX.Element;
  /** Native 960x680 Settings dialog (`SIGO-1119` / `SIGO-1120`; placeholder in `SIGO-1104`). */
  readonly settingsDialog?: (props: {
    readonly open: Accessor<boolean>;
    readonly onOpenChange: (open: boolean) => void;
  }) => JSX.Element;
  /** Toast viewport and UndoCloseToast (`SIGO-1111`). */
  readonly toasts?: () => JSX.Element;
}

export interface DeskShellSlots {
  readonly titleBar?: DeskShellTitleBarSlots;
  readonly sidebar?: DeskShellSidebarSlots;
  readonly mainStage?: DeskShellMainStageSlots;
  readonly rightRail?: DeskShellRightRailSlot;
  readonly overlays?: DeskShellOverlaySlots;
}
