import type { PaneChromeSliceVm, PaneChromeVm, PaneSummarySnapshot } from "sigo-native";

import type { PaneViewMode } from "../../chat/index.ts";
import type { DesktopMenuEntry } from "../../ui/index.ts";

export type PaneFocusSurface = "surface-pane-solo" | "surface-pane" | "surface-pane-dim";

export type ChatDetailMode = "normal" | "detailed";

export interface PaneTransferNotice {
  readonly kind: "uploading" | "done" | "error";
  readonly title: string;
  readonly meta?: string;
  readonly detail?: string;
  /** 0..100 when uploading; omitted when indeterminate or settled. */
  readonly progressPercent?: number;
  readonly onCancel?: () => void;
  readonly onRetry?: () => void;
  readonly onDismiss?: () => void;
}

/** 10-frame Braille spinner cycle shared across all In progress indicators at 3 FPS (333 ms). */
export const BRAILLE_SPINNER_FRAMES = [
  "\u280B",
  "\u2819",
  "\u2839",
  "\u2838",
  "\u283C",
  "\u2834",
  "\u2826",
  "\u2827",
  "\u2807",
  "\u280F",
] as const;

export const BRAILLE_SPINNER_INTERVAL_MS = 333;

export const MIN_PANE_FONT_SIZE_PX = 10;
export const MAX_PANE_FONT_SIZE_PX = 20;

/**
 * Resolves the 3-state focus background surface for a pane card (Decision 0138):
 * - Solo visible pane (single-pane tab or zoomed): `surface-pane-solo`
 * - Multi-pane focused: `surface-pane`
 * - Multi-pane unfocused: `surface-pane-dim`
 */
export function resolvePaneFocusSurface(focused: boolean, solo: boolean): PaneFocusSurface {
  if (solo) return "surface-pane-solo";
  return focused ? "surface-pane" : "surface-pane-dim";
}

/**
 * Decision 0138: ONLY an unfocused pane in `Needs you` state carries the 1.5px attention ring.
 * Focused panes never carry an outer stroke.
 */
export function shouldShowAttentionRing(
  focused: boolean,
  agentState: string | null | undefined,
): boolean {
  return !focused && agentState === "Needs you";
}

/**
 * Formats a terminal ID for copying, prefixing `<machine>/` when the terminal lives on a
 * remote machine (`DeskPaneName.dc.html`, Decision 0144).
 */
export function formatCopyTerminalId(
  terminalId: string,
  isRemoteMachine: boolean,
  machineName: string | null | undefined,
): string {
  const trimmedMachine = machineName?.trim() ?? "";
  if (isRemoteMachine && trimmedMachine.length > 0) {
    return `${trimmedMachine}/${terminalId}`;
  }
  return terminalId;
}

function basenameOfPath(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  if (trimmed.length === 0 || trimmed === "~") return "~";
  const idx = trimmed.lastIndexOf("/");
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

/**
 * Builds the priority-truncated subtitle shown beside the pane title:
 * - Other user typing hint when another holder is actively typing
 * - Otherwise `agent · worktree/cwd · machine` (omitting empty/duplicate segments)
 */
export function formatPaneSubtitle(pane: PaneChromeSliceVm): string {
  const holder = pane.otherHolder.trim();
  if (holder.length > 0 && pane.controlState !== "Observing") {
    return `${holder} just typed`;
  }
  const parts: string[] = [];
  const program = (pane.programName ?? pane.programKey ?? "").trim();
  if (program.length > 0 && program.toLowerCase() !== pane.title.trim().toLowerCase()) {
    parts.push(program);
  }
  if (pane.cwd && pane.cwd.trim().length > 0) {
    const folder = basenameOfPath(pane.cwd.trim());
    if (folder.length > 0 && folder !== pane.title.trim()) {
      parts.push(folder);
    }
  }
  if (pane.isRemoteMachine && pane.machineName && pane.machineName.trim().length > 0) {
    parts.push(pane.machineName.trim());
  }
  return parts.join(" \u00B7 ");
}

export function fallbackPaneSliceFromLegacy(
  paneId: string,
  layoutPane: PaneChromeVm | undefined,
  livePane: PaneSummarySnapshot | undefined,
): PaneChromeSliceVm {
  return {
    paneId,
    environmentId: "",
    coreId: "",
    terminalId: layoutPane?.terminalId ?? livePane?.terminalId ?? "",
    title: layoutPane?.title ?? livePane?.title ?? paneId,
    cwd: null,
    progress: null,
    programKey: null,
    programName: null,
    isAgent: false,
    agentState: layoutPane?.agentState ?? null,
    chatAvailable: false,
    controlState: layoutPane?.controlState ?? livePane?.controlState ?? "Controlling",
    otherHolder: livePane?.otherHolder ?? "",
    viewerPresence: livePane?.viewerPresenceLabel ?? "",
    viewers: livePane?.viewers ? [...livePane.viewers] : [],
    attentionMessage: null,
    isRemoteMachine: livePane?.isRemoteMachine ?? false,
    machineName: null,
    filePath: null,
    cols: layoutPane?.cols ?? livePane?.cols ?? 80,
    rows: layoutPane?.rows ?? livePane?.rows ?? 24,
    visible: layoutPane?.visible ?? livePane?.visible ?? true,
    focused: layoutPane?.focused ?? livePane?.focused ?? false,
    zoomed: layoutPane?.zoomed ?? false,
    solo: layoutPane?.solo ?? false,
    exited: layoutPane?.exited ?? false,
    exitCode: null,
    fitLocked: layoutPane?.fitLocked ?? false,
  };
}

export interface PaneMenuBuildContext {
  readonly paneId: string;
  readonly terminalId: string;
  readonly copyableTerminalId: string;
  readonly chatAvailable: boolean;
  readonly viewMode: PaneViewMode;
  readonly chatDetailMode: ChatDetailMode;
  readonly zoomed: boolean;
  /** The tab has no other pane. */
  readonly solo: boolean;
  readonly fontSizePx: number;
  readonly onSetViewMode: (mode: PaneViewMode) => void;
  readonly onSetChatDetailMode: (mode: ChatDetailMode) => void;
  readonly onSplitRight: () => void;
  readonly onSplitDown: () => void;
  readonly onToggleZoom: () => void;
  readonly onResize: () => void;
  readonly onStepFontSize: (direction: -1 | 0 | 1) => void;
  readonly onStartRename: () => void;
  readonly onCopyTerminalId: () => void;
  readonly onInsertFile: () => void;
  readonly onClosePane: () => void;
  readonly onEndTerminal: () => void;
}

/** Why `Resize pane` is off, or `null` when a divider can move. */
function resizeUnavailable(ctx: PaneMenuBuildContext): string | null {
  if (ctx.solo) return "no split";
  return ctx.zoomed ? "show split first" : null;
}

function chatViewItems(ctx: PaneMenuBuildContext): DesktopMenuEntry[] {
  return [
    { id: "chat-view", label: "Chat view", disabled: true },
    {
      id: "chat-normal",
      label: "Normal",
      checked: ctx.chatDetailMode === "normal",
      onSelect: () => ctx.onSetChatDetailMode("normal"),
    },
    {
      id: "chat-detailed",
      label: "Detailed",
      checked: ctx.chatDetailMode === "detailed",
      onSelect: () => ctx.onSetChatDetailMode("detailed"),
    },
    { type: "separator" },
  ];
}

/**
 * The `More` submenu (Decision 0180): Chat view, Resize pane and Font size, all one level deep. The
 * headings are disabled rows and a reason follows its label, because an `NSMenu` item has neither
 * a heading style nor a note on the right.
 */
function buildMoreMenuItems(ctx: PaneMenuBuildContext): DesktopMenuEntry[] {
  const unavailable = resizeUnavailable(ctx);
  return [
    ...(ctx.chatAvailable ? chatViewItems(ctx) : []),
    {
      id: "resize-pane",
      label: unavailable ? `Resize pane (${unavailable})` : "Resize pane",
      disabled: unavailable !== null,
      onSelect: ctx.onResize,
    },
    { type: "separator" },
    { id: "font-size", label: `Font size (${ctx.fontSizePx}px)`, disabled: true },
    {
      id: "font-increase",
      label: "Increase font size",
      shortcut: "mod+=",
      disabled: ctx.fontSizePx >= MAX_PANE_FONT_SIZE_PX,
      onSelect: () => ctx.onStepFontSize(1),
    },
    {
      id: "font-decrease",
      label: "Decrease font size",
      shortcut: "mod+-",
      disabled: ctx.fontSizePx <= MIN_PANE_FONT_SIZE_PX,
      onSelect: () => ctx.onStepFontSize(-1),
    },
    {
      id: "font-reset",
      label: "Reset font size",
      shortcut: "mod+0",
      onSelect: () => ctx.onStepFontSize(0),
    },
  ];
}

/**
 * Builds the native `NSMenu` descriptor for the pane header `...` button and right-click menu
 * (`PaneCard.dc.html`, Decision 0156).
 */
export function buildPaneMenuItems(ctx: PaneMenuBuildContext): DesktopMenuEntry[] {
  const items: DesktopMenuEntry[] = [];

  if (ctx.chatAvailable) {
    items.push(
      {
        id: "view-mode",
        label: "View",
        icon: "columns-2",
        submenu: [
          {
            id: "view-terminal",
            label: "Terminal",
            checked: ctx.viewMode === "terminal",
            onSelect: () => ctx.onSetViewMode("terminal"),
          },
          {
            id: "view-chat",
            label: "Chat",
            checked: ctx.viewMode === "chat",
            onSelect: () => ctx.onSetViewMode("chat"),
          },
        ],
      },
      { type: "separator" },
    );
  }

  items.push(
    {
      id: "split-right",
      label: "Split right",
      icon: "columns-2",
      shortcut: "mod+d",
      disabled: ctx.terminalId.length === 0,
      onSelect: ctx.onSplitRight,
    },
    {
      id: "split-down",
      label: "Split down",
      icon: "rows-2",
      shortcut: "mod+shift+d",
      disabled: ctx.terminalId.length === 0,
      onSelect: ctx.onSplitDown,
    },
    {
      id: "toggle-zoom",
      label: ctx.zoomed ? "Restore pane" : "Zoom pane",
      icon: ctx.zoomed ? "minimize-2" : "maximize-2",
      onSelect: ctx.onToggleZoom,
    },
    { type: "separator" },
    {
      id: "rename-pane",
      label: "Rename pane",
      icon: "pencil",
      onSelect: ctx.onStartRename,
    },
    {
      id: "copy-terminal-id",
      label:
        ctx.copyableTerminalId.length > 0
          ? `Copy terminal ID (${ctx.copyableTerminalId})`
          : "Copy terminal ID",
      icon: "copy",
      onSelect: ctx.onCopyTerminalId,
    },
    {
      id: "insert-file",
      label: "Insert file...",
      icon: "paperclip",
      shortcut: "mod+shift+o",
      onSelect: ctx.onInsertFile,
    },
    { id: "more", label: "More", icon: "more-horizontal", submenu: buildMoreMenuItems(ctx) },
    { type: "separator" },
    {
      id: "close-pane",
      label: "Close pane (keep running)",
      icon: "x",
      shortcut: "mod+w",
      onSelect: ctx.onClosePane,
    },
    {
      id: "end-terminal",
      label: "End terminal",
      icon: "trash-2",
      destructive: true,
      onSelect: ctx.onEndTerminal,
    },
  );

  return items;
}
