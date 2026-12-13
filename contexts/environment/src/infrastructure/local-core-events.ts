import {
  CoreIdentityChangedError,
  type CoreHeartbeatEvent,
  type CoreRpcSession,
  type CoreSessionError,
} from "@sigo/hc-rpc";

import type { CoreLogRecordInput } from "./core-log.ts";
import type { CoreIdentityChangedEvent, ManagedCoreEntry } from "./local-core-manager-types.ts";

export interface CoreEventHandlerHost {
  isClosed(): boolean;
  isCurrent(entry: ManagedCoreEntry): boolean;
  suspended(): boolean;
  emitDiagnostic(event: CoreLogRecordInput): void;
  emitStatusChanged(entry: ManagedCoreEntry): void;
  clearReconnectTimer(entry: ManagedCoreEntry): void;
  scheduleReconnect(entry: ManagedCoreEntry): void;
  handleIdentityChanged(entry: ManagedCoreEntry, error: CoreIdentityChangedError): void;
  onIdentityChanged(event: CoreIdentityChangedEvent): void;
}

export function handleHeartbeat(
  host: CoreEventHandlerHost,
  entry: ManagedCoreEntry,
  event: CoreHeartbeatEvent,
): void {
  if (host.isClosed() || !host.isCurrent(entry)) return;
  // Reject heartbeat events from prior generations.
  if (event.generation !== entry.generation) return;

  if (event.outcome === "ok") {
    if (event.trigger === "wake") {
      host.emitDiagnostic({
        kind: "connected",
        scope: "local_core",
        stage: "heartbeat",
        code: "ok",
        outcome: "ok",
        sockets: [entry.path],
        durationMs: event.durationMs,
        generation: event.generation,
      });
    }
    return;
  }

  if (event.outcome === "identity_changed") {
    host.handleIdentityChanged(
      entry,
      new CoreIdentityChangedError({
        ...(entry.expectedCoreId && { expectedCoreId: entry.expectedCoreId }),
      }),
    );
    return;
  }

  if (!host.suspended()) {
    host.emitDiagnostic({
      kind: "unreachable",
      scope: "local_core",
      stage: "heartbeat",
      code: event.code ?? "timeout",
      outcome: "failed",
      sockets: [entry.path],
      durationMs: event.durationMs,
      generation: event.generation,
    });
  }
}

export function handleSessionClose(
  host: CoreEventHandlerHost,
  entry: ManagedCoreEntry,
  session: CoreRpcSession,
  closeError: CoreSessionError,
): void {
  // Reject close callbacks from prior session generations.
  if (entry.session !== session) return;
  entry.session = undefined;
  if (host.isClosed() || !host.isCurrent(entry)) return;

  if (closeError.stage === "identity" && closeError.code === "identity_changed") {
    const cause = closeError.cause;
    host.handleIdentityChanged(
      entry,
      cause instanceof CoreIdentityChangedError
        ? cause
        : new CoreIdentityChangedError({
            ...(entry.expectedCoreId && { expectedCoreId: entry.expectedCoreId }),
          }),
    );
    return;
  }

  entry.lastErrorStage = closeError.stage;
  entry.lastErrorCode = closeError.code;

  if (closeError.stage === "stream") {
    host.emitDiagnostic({
      kind: "unreachable",
      scope: "local_core",
      stage: "close",
      code: closeError.code,
      outcome: host.suspended() ? "suspended" : "reconnecting",
      sockets: [entry.path],
      generation: session.generation,
    });
  }

  if (host.suspended()) {
    // Disconnects during suspend do not count as consecutive failures or schedule backoff; recheck immediately on wake.
    entry.state = "reconnecting";
    entry.nextRetryAt = null;
    host.emitStatusChanged(entry);
    return;
  }

  host.scheduleReconnect(entry);
}

export function handleIdentityChanged(
  host: CoreEventHandlerHost,
  entry: ManagedCoreEntry,
  error: CoreIdentityChangedError,
): void {
  const alreadyLocked = entry.identityLocked;
  host.clearReconnectTimer(entry);
  entry.identityLocked = true;
  entry.session = undefined;
  entry.state = "unreachable";
  entry.nextRetryAt = null;
  entry.lastErrorStage = "identity";
  entry.lastErrorCode = "identity_changed";
  entry.lastDirectoryAll = undefined;
  entry.lastDirectoryLive = undefined;
  entry.lastProjectedAt = null;
  host.emitStatusChanged(entry);
  if (alreadyLocked) return;

  host.emitDiagnostic({
    kind: "unreachable",
    scope: "local_core",
    stage: "identity",
    code: "identity_changed",
    outcome: "identity_changed",
    sockets: [entry.path],
    generation: entry.generation,
  });
  if (entry.expectedCoreId) {
    host.onIdentityChanged({
      path: entry.path,
      expectedCoreId: error.expectedCoreId ?? entry.expectedCoreId,
      actualCoreId: error.actualCoreId,
      generation: entry.generation,
    });
  }
}
