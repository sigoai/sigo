import { reportHandoffFocus } from "@sigo/notifications/client";
import type { HandoffFocus, TerminalReference } from "@sigo/terminals/contract";
import { useEffect } from "react";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { onDaemonConnected } from "./daemon-connection.ts";
import type { DesktopWorkbench } from "./desktop-workbench.ts";
import { useDesktopBridge } from "./use-desktop-bridge.ts";

// Handoff (Desktop): as a regular client of the local Host daemon, the workbench reports the last focused
// terminal via `NotificationsService/ReportHandoffFocus` (ADR-0014) along with its focus start timestamp.
// Terminal Peek reports on mount; layout panes report on focus or pointer down.
// When a terminal view unmounts while it is still the last focused one, it reports no focus. Window blur
// does not clear the last focused terminal. After Host daemon restarts, focus is re-reported with the
// original start timestamp. Only Desktop reports focus (only Desktop tracks idle state), and nothing is
// reported when viewing another computer (handoff only tracks terminals on this computer).

let reported: { key: string; focus: HandoffFocus } | undefined;

function keyOf({ coreId, terminalId }: TerminalReference) {
  return JSON.stringify([coreId, terminalId]);
}

function send(client: EnvironmentClient, focus: HandoffFocus) {
  // Reporting failures (e.g., while Host daemon is restarting) do not affect terminal viewing; focus is re-reported once restart completes or on the next focus event.
  reportHandoffFocus(client.rpc, focus).catch((error: unknown) => console.error(error));
}

function focus(client: EnvironmentClient, reference: TerminalReference) {
  const key = keyOf(reference);
  if (key === reported?.key) return;
  const terminal = { coreId: reference.coreId, terminalId: reference.terminalId };
  const next = { key, focus: { terminal, since: Date.now() } };
  reported = next;
  send(client, next.focus);
}

function release(client: EnvironmentClient, reference: TerminalReference) {
  if (keyOf(reference) !== reported?.key) return;
  reported = undefined;
  send(client, { terminal: null, since: Date.now() });
}

/** Re-report the last focused view with its original start time on every new Host daemon connection (Host daemon does not persist pre-restart focus). */
function resendAfterRestart(
  desktop: DesktopWorkbench,
  client: EnvironmentClient,
  reference: TerminalReference,
) {
  return onDaemonConnected(desktop, () => {
    const current = reported;
    if (current?.key === keyOf(reference)) send(client, current.focus);
  });
}

/**
 * Reports Desktop focus on a terminal view; Terminal Peek reports when its view mounts.
 * Returns event handlers to attach to the view root, or an empty object outside Desktop.
 */
export function useDesktopFocus(reference: TerminalReference, peek: boolean) {
  // Report focus only when Desktop's main area shows the local environment; reports go to the local Host daemon.
  const desktop = useDesktopBridge();
  const { local, client } = useWorkbench();
  const bridge = local ? desktop : undefined;
  const { environmentId, coreId, terminalId } = reference;
  useEffect(() => {
    if (!bridge) return;
    const current = { environmentId, coreId, terminalId };
    if (peek) focus(client, current);
    const stopResending = resendAfterRestart(bridge, client, current);
    return () => {
      stopResending();
      release(client, current);
    };
  }, [bridge, client, environmentId, coreId, terminalId, peek]);
  if (!bridge) return {};
  return {
    onFocusCapture: () => focus(client, reference),
    onPointerDownCapture: () => focus(client, reference),
  };
}
