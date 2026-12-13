import type { ClientTransportScope, PaneStreamScope } from "@sigo/environment/contract";
import type { TerminalDirectory } from "@sigo/terminals/contract";

import { isDirectoryStale } from "./directory-freshness.ts";
import type { ViewStatus } from "./terminal-session-types.ts";

// Unified classification of the four Web workbench connection scopes (SIGO-262):
// 1. Client-to-environment transport (Host daemon unreachable / Relay disconnected / unauthorized)
// 2. Local core (or remote computer host core) loss (only from Host daemon-pushed localCoreStatus or 503 core_unavailable)
// 3. Machine target offline / identity mismatch (isolated per target in machine-target-status.ts)
// 4. Single-pane terminal stream interruption (pauses only that pane and keeps the last frame without affecting other panes)

export interface ConnectionScopesInput {
  readonly local: boolean;
  readonly desktop: boolean;
  readonly hostDaemonServing: boolean;
  readonly transportScope: ClientTransportScope;
  readonly coreUnavailable: boolean;
  readonly directory: TerminalDirectory | undefined;
}

export interface ResolvedConnectionScopes {
  /** Scope 1: client-to-environment transport state. */
  readonly transport: ClientTransportScope;
  /** Whether client-to-environment transport is lost (Host daemon unreachable or Relay disconnected). */
  readonly transportLost: boolean;
  /** Scope 2 (local workbench): Host daemon is reachable but the local core is lost. */
  readonly localCoreLost: boolean;
  /** Scope 2 (Relay Web): Relay and remote Host daemon are reachable, but the host core on the remote computer is lost. */
  readonly remoteCoreLost: boolean;
  /** Directory is awaiting sync (stale/syncing) while the session itself is healthy; panes stay usable. */
  readonly directoryStale: boolean;
  /** Whether to dim the entire main area (only when local core is truly lost, per DeskStateCoreLost). */
  readonly dimMain: boolean;
  /** Whether an environment-layer fault requires pausing open panes. */
  readonly pausesPanes: boolean;
}

export function resolveConnectionScopes(input: ConnectionScopesInput): ResolvedConnectionScopes {
  const { local, desktop, hostDaemonServing, transportScope, coreUnavailable, directory } = input;
  const transport: ClientTransportScope =
    desktop && local && !hostDaemonServing ? "host_daemon_unavailable" : transportScope;
  const transportLost =
    transport === "host_daemon_unavailable" || transport === "relay_disconnected";
  const coreState = directory?.coreStatus?.state;
  const coreLost =
    !transportLost &&
    transport !== "unauthorized" &&
    (coreUnavailable || coreState === "reconnecting" || coreState === "unreachable");
  const localCoreLost = local && coreLost;
  const remoteCoreLost = !local && coreLost;
  const directoryStale = !transportLost && !coreLost && isDirectoryStale(directory);
  // On desktop when Host daemon exits, the native TerminalHost channel stays alive; on local browser when Host daemon disconnects, show the transport banner and per-pane stream state rather than misreporting core loss.
  const pausesPanes = coreLost || (!local && transport === "relay_disconnected");
  return {
    transport,
    transportLost,
    localCoreLost,
    remoteCoreLost,
    directoryStale,
    dimMain: localCoreLost,
    pausesPanes,
  };
}

/** Scope 4: map a single pane's connection state to the canonical `PaneStreamScope`. */
export function resolvePaneStreamScope({
  status,
  pausedByLoss,
  exited,
  hostUnavailable = false,
}: {
  status: ViewStatus;
  pausedByLoss: boolean;
  exited: boolean;
  hostUnavailable?: boolean;
}): PaneStreamScope {
  if (exited) return "finished";
  if (pausedByLoss) return "paused";
  if (hostUnavailable) return "host_unavailable";
  if (status === "viewing" || status === "connecting") return "live";
  return "disconnected";
}
