import { offlineSnapshotTtl } from "@sigo/state";
import type { KeyedStore } from "@sigo/state";

import type {
  EnvironmentProjectionState,
  EnvironmentStreamEvent,
  ProjectedTerminal,
} from "../contract.ts";
import { terminalStoreKey } from "./projection-index.ts";
import {
  INITIAL_ENVIRONMENT_PROJECTION,
  type EnvironmentProjectionStoreState,
  type EnvironmentRefusal,
} from "./projection-store-types.ts";
import { reduceEnvironmentStreamEvent } from "./stream-recovery.ts";

/** Keeps the keyed terminal projection aligned with the latest environment directory. */
export function indexTerminals(
  terminals: KeyedStore<string, ProjectedTerminal>,
  previous: EnvironmentProjectionState | undefined,
  next: EnvironmentProjectionState | undefined,
): void {
  if (previous?.directory === next?.directory) return;
  if (!next) {
    terminals.clear();
    return;
  }
  const previousCores = new Map(previous?.directory.cores.map((core) => [core.coreId, core]));
  for (const core of next.directory.cores) {
    const old = previousCores.get(core.coreId);
    previousCores.delete(core.coreId);
    if (old?.terminals === core.terminals) continue;
    const removed = new Set(old?.terminals.map(({ terminalId }) => terminalId));
    for (const terminal of core.terminals) {
      removed.delete(terminal.terminalId);
      terminals.set(terminalStoreKey(core.coreId, terminal.terminalId), terminal);
    }
    for (const terminalId of removed) terminals.delete(terminalStoreKey(core.coreId, terminalId));
  }
  for (const core of previousCores.values()) {
    for (const terminal of core.terminals)
      terminals.delete(terminalStoreKey(core.coreId, terminal.terminalId));
  }
}

/** State published when the Environment refuses or does not authorize this client. */
export function refusedState(
  current: EnvironmentProjectionStoreState,
  via: "local" | "relay",
  reason: EnvironmentRefusal | undefined,
  error: unknown,
): EnvironmentProjectionStoreState {
  const refusal = reason ?? (via === "relay" ? "grant_rejected" : undefined);
  const now = Date.now();
  return {
    ...INITIAL_ENVIRONMENT_PROJECTION,
    status: refusal ? "refused" : "local_unauthorized",
    transportScope: "unauthorized",
    refusal,
    error,
    errorUpdatedAt: now,
    disconnectedAt: now,
    streamDisconnected: true,
    recoveries: current.recoveries,
  };
}

/** State published after the stream drops and a retry is scheduled. */
export function disconnectedState(
  current: EnvironmentProjectionStoreState,
  via: "local" | "relay",
  input: {
    coreUnavailable: boolean;
    error: unknown;
    attempt: number;
    delay: number | null;
  },
): EnvironmentProjectionStoreState {
  const now = Date.now();
  return {
    ...current,
    status: current.projection ? "ready" : input.coreUnavailable ? "connecting" : "error",
    transportScope: input.coreUnavailable
      ? "connected"
      : via === "local"
        ? "host_daemon_unavailable"
        : "relay_disconnected",
    coreUnavailable: input.coreUnavailable,
    error: input.error,
    errorUpdatedAt: now,
    disconnectedAt: current.disconnectedAt || now,
    streamDisconnected: !input.coreUnavailable,
    retryAttempt: input.attempt,
    nextRetryAt: input.delay === null ? null : now + input.delay,
    renewing: false,
  };
}

/** Applies one stream event to the projection, reporting whether a snapshot resync is required. */
export function applyStreamEvent(
  current: EnvironmentProjectionStoreState,
  event: EnvironmentStreamEvent,
  forceReset: boolean,
): { state: EnvironmentProjectionStoreState; resync: boolean } {
  const result = reduceEnvironmentStreamEvent(current.projection, event, {
    forceReset,
    hadDisconnection: current.streamDisconnected || current.coreUnavailable,
  });
  if (result.kind === "resync") return { state: current, resync: true };
  return {
    state: {
      ...INITIAL_ENVIRONMENT_PROJECTION,
      status: "ready",
      transportScope: "connected",
      projection: result.state,
      updatedAt: Date.now(),
      errorUpdatedAt: current.errorUpdatedAt,
      recoveries: current.recoveries + Number(result.recovered && current.projection !== undefined),
    },
    resync: false,
  };
}

export function offlineProjectionState(
  current: EnvironmentProjectionStoreState,
  event: EnvironmentStreamEvent,
  savedAt: number,
): EnvironmentProjectionStoreState | undefined {
  if (
    current.status === "approval" ||
    current.status === "disconnected" ||
    savedAt + offlineSnapshotTtl <= Date.now()
  )
    return undefined;
  const result = reduceEnvironmentStreamEvent(undefined, event);
  if (result.kind === "resync") return undefined;
  return {
    ...current,
    status: "ready",
    projection: result.state,
    offlineSnapshotAt: savedAt,
    updatedAt: savedAt,
    transportScope: "reconnecting",
    streamDisconnected: true,
  };
}

export function scheduleOfflineExpiry(
  savedAt: number | undefined,
  expire: () => void,
): ReturnType<typeof setTimeout> | undefined {
  if (savedAt !== undefined)
    return setTimeout(expire, Math.max(0, savedAt + offlineSnapshotTtl - Date.now()));
}

export function expiredProjectionState(
  current: EnvironmentProjectionStoreState,
): EnvironmentProjectionStoreState {
  return {
    ...INITIAL_ENVIRONMENT_PROJECTION,
    transportScope: current.transportScope,
    streamDisconnected: true,
  };
}

export function isProjectionRefused(state: EnvironmentProjectionStoreState): boolean {
  return state.status === "refused" || state.status === "local_unauthorized";
}

export function hasUnseededProjection(state: EnvironmentProjectionStoreState): boolean {
  return !state.projection && !isProjectionRefused(state);
}

export function retryingProjectionState(
  current: EnvironmentProjectionStoreState,
): EnvironmentProjectionStoreState {
  const { projection, updatedAt, recoveries, offlineSnapshotAt } = current;
  return {
    ...INITIAL_ENVIRONMENT_PROJECTION,
    ...(projection && { status: "ready", projection, updatedAt, recoveries, offlineSnapshotAt }),
  };
}

export function signedOutProjectionState(
  refusal: EnvironmentRefusal | undefined,
): EnvironmentProjectionStoreState {
  return {
    ...INITIAL_ENVIRONMENT_PROJECTION,
    status: refusal ? "refused" : "disconnected",
    refusal,
    transportScope: "unauthorized",
    streamDisconnected: true,
  };
}
