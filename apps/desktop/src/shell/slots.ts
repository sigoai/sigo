import type { Accessor, JSX } from "nsh";

import type { RightRailPresentation, SidebarPresentation } from "./narrow-window.ts";

/**
 * Slot contracts for the persistent `DeskShell` (SIGO-1104). Features plug into their slot
 * without changing the shell frame.
 */

export type MainStageMode = "workbench" | "emptyWork" | "coreLost" | "recovery" | "webSurface";

export interface DeskShellChromeContext {
  readonly fullScreen: Accessor<boolean>;
  /** Middle of the window controls and of the buttons beside them (`resolveBarLine`). */
  readonly barLine: Accessor<number>;
  readonly sidebarMode: Accessor<SidebarPresentation>;
  readonly rightRailMode: Accessor<RightRailPresentation>;
  readonly activeStageMode: Accessor<MainStageMode>;
  readonly onToggleSidebar: () => void;
  readonly onToggleRightRail: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenSearch: () => void;
}

export interface DeskShellMainStageSlots {
  /** Persistent flat pane workbench (`SplitTree`, `SIGO-1117` / `SIGO-1118`). Hidden, never unmounted. */
  readonly workbench?: (props: {
    readonly hidden: Accessor<boolean>;
    readonly onePane: Accessor<boolean>;
  }) => JSX.Element;
  /** The tabs of the Space in front (decision 0179). */
  readonly tabs?: () => JSX.Element;
  /** What to do while there is nothing to show (`DeskStateEmptyWork`). */
  readonly emptyWork?: (props: {
    readonly active: Accessor<boolean>;
    readonly onePane: Accessor<boolean>;
  }) => JSX.Element;
  /** Disconnected local core / transport banner (`DeskStateCoreLost`). */
  readonly coreLost?: () => JSX.Element;
  /** Resident Web surface (`sigo.webview`). Hidden, never unmounted. */
  readonly webSurface?: (props: {
    readonly active: Accessor<boolean>;
    /**
     * From the edge of a full page, which draws its own cards, to the end of the window controls.
     * None in a peek, which is in a native card below its own header.
     */
    readonly headerInset: Accessor<number | undefined>;
  }) => JSX.Element;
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
  /** Toast viewport and UndoCloseToast (`SIGO-1111`). */
  readonly toasts?: () => JSX.Element;
}

export interface DeskShellSlots {
  /** Rows and account button under the Search strip (`DeskSidebar`). */
  readonly sidebar?: (ctx: DeskShellChromeContext) => JSX.Element;
  readonly mainStage?: DeskShellMainStageSlots;
  readonly rightRail?: DeskShellRightRailSlot;
  readonly overlays?: DeskShellOverlaySlots;
}
