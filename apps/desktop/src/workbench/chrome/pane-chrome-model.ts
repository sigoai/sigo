import type { PaneChromeSliceVm, PaneChromeVm, PaneSummarySnapshot } from "sigo-native";

export type PaneFocusSurface = "surface-pane" | "surface-pane-dim";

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

/** `This is how it looked 12 minutes ago.` for a pane whose computer went offline. */
export function offlineLook(seenAtMs: number, nowMs = Date.now()): string {
  if (seenAtMs <= 0) return "What you see may be old.";
  const minutes = Math.floor(Math.max(0, nowMs - seenAtMs) / 60_000);
  if (minutes < 1) return "This is how it looked a moment ago.";
  const [count, unit] =
    minutes < 60
      ? [minutes, "minute"]
      : minutes < 1440
        ? [Math.floor(minutes / 60), "hour"]
        : [Math.floor(minutes / 1440), "day"];
  return `This is how it looked ${count} ${unit}${count === 1 ? "" : "s"} ago.`;
}

export const MIN_PANE_FONT_SIZE_PX = 10;
export const MAX_PANE_FONT_SIZE_PX = 20;

/** Focus is the card's background alone (decisions 0138 and 0168); the only pane in view has it. */
export function resolvePaneFocusSurface(focused: boolean, solo: boolean): PaneFocusSurface {
  return focused || solo ? "surface-pane" : "surface-pane-dim";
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

/** Secondary words at the right of the title row: who else just typed here. */
export function paneNote(pane: PaneChromeSliceVm): string {
  const holder = pane.otherHolder.trim();
  return holder.length > 0 && pane.controlState !== "Observing" ? `${holder} just typed` : "";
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

/** Why keys do not reach the terminal of a pane now, or empty when they do. */
export function paneKeyboardStatus(
  pane: PaneSummarySnapshot | undefined,
  terminalId: string,
): string {
  if (!pane || pane.terminalId !== terminalId || pane.controlState === "Mounting") {
    return "Waiting for terminal...";
  }
  if (pane.inputGated) return "Waiting for terminal input...";
  if (pane.keyboardAccess === "output") return "Reviewing output. Press Enter to resume input.";
  if (pane.controlState === "Taking") return "Taking control...";
  return "";
}
