// Terminal observer view model: pane status, connection issue, control/viewing flags, and terminal palette.
import { useConnectionNotice } from "@sigo/environment/headless";
import type { TerminalGrid } from "@sigo/terminals/contract";

import {
  findMachineForCore,
  resolveTerminalConnectionIssue,
} from "./environment/connection-scope.ts";
import type { TerminalPaneStatus } from "./environment/connection-scope.ts";
import type { MobileEnvironmentProjectionState } from "./environment/environment-projection.ts";
import { useElevations } from "./platform/theme/elevation.ts";
import { useTerminalPalette } from "./platform/theme/useTerminalPalette.ts";
import { useThemeColors } from "./platform/theme/useThemeColors.ts";
import type { TerminalLink } from "./terminal-link.ts";
import { projectObserverFrame, type ObserverFrame } from "./terminal-observer-frame.ts";
import type { ObserverControlState } from "./terminal-observer-surface.ts";

export function useTerminalObserverModel({
  status,
  lastFrameAt,
  environmentState,
  link,
  connectionProbe,
  active,
  visible,
  screenText,
  observerFrame,
  preferredGrid,
  scrollHistory,
  control,
  observedGrid,
  previewFontSize,
  terminalFontPoints,
}: {
  readonly status: TerminalPaneStatus;
  readonly lastFrameAt: number | undefined;
  readonly environmentState: MobileEnvironmentProjectionState | undefined;
  readonly link: TerminalLink;
  readonly connectionProbe: boolean;
  readonly active: boolean;
  readonly visible: boolean;
  readonly screenText: string | undefined;
  readonly observerFrame: ObserverFrame | undefined;
  readonly preferredGrid: TerminalGrid | undefined;
  readonly scrollHistory: boolean;
  readonly control: ObserverControlState | undefined;
  readonly observedGrid: { readonly cellWidth: number } | undefined;
  readonly previewFontSize: number | undefined;
  readonly terminalFontPoints: number;
}) {
  const attaching = status === "connecting" || status === "reconnecting";
  const failed = !attaching && status !== "observing";
  const reconnectingWithFrame = status === "reconnecting" && lastFrameAt !== undefined;
  const machineStatus = findMachineForCore(environmentState?.projection, link.reference.coreId);
  const connectionIssue = resolveTerminalConnectionIssue({
    transport: environmentState?.transport,
    localCore: environmentState?.projection?.localCore,
    machine: machineStatus,
    paneStatus: status,
  });
  const upstreamBlocked =
    connectionIssue !== undefined &&
    (connectionIssue.scope === "machine_target" || connectionIssue.scope === "local_core");
  const identityMismatch = Boolean(connectionIssue?.identityMismatch);
  const connectionInterrupted =
    status === "reconnecting" ||
    status === "disconnected" ||
    Boolean(connectionIssue?.blocking) ||
    environmentState?.transport === "relay_disconnected" ||
    environmentState?.transport === "reconnecting";
  const connectionNotice = useConnectionNotice(
    connectionInterrupted,
    status === "unavailable" ||
      status === "failed" ||
      identityMismatch ||
      environmentState?.projection?.localCore.lastErrorCode === "identity_changed",
  );
  const inputBlocked =
    status !== "observing" || connectionProbe || Boolean(connectionIssue?.blocking);
  const keysDuringReconnect =
    active &&
    visible &&
    lastFrameAt !== undefined &&
    !identityMismatch &&
    (status === "disconnected" || status === "reconnecting");

  // Keep the last frame after disconnect/unavailable: do not force-close an open screen-text panel and keep menu read available (SIGO-202 A6).
  const readingText = screenText !== undefined;
  const viewing = status === "observing" && !inputBlocked && !readingText;
  const canRead = status === "observing" || lastFrameAt !== undefined;
  const controlling = status === "observing" && !inputBlocked && control?.writable;
  const flowColumns = preferredGrid?.cols;
  const flow =
    observerFrame && flowColumns ? projectObserverFrame(observerFrame, flowColumns) : undefined;
  const displayedFlow = controlling || scrollHistory ? undefined : flow;
  const colors = useThemeColors();
  const terminalColors = useTerminalPalette();
  const terminalElevation = useElevations();

  // Match the measured native pitch to JetBrains Mono's 0.6em advance.
  const baseFontPoints = observedGrid ? Math.round(observedGrid.cellWidth / 0.6) : undefined;
  const fontScale =
    baseFontPoints === undefined ? 1 : (previewFontSize ?? terminalFontPoints) / baseFontPoints;

  return {
    attaching,
    failed,
    reconnectingWithFrame,
    connectionIssue,
    upstreamBlocked,
    identityMismatch,
    connectionInterrupted,
    connectionNotice,
    inputBlocked,
    keysDuringReconnect,
    readingText,
    viewing,
    canRead,
    controlling,
    flow,
    displayedFlow,
    colors,
    terminalColors,
    terminalElevation,
    baseFontPoints,
    fontScale,
  };
}
