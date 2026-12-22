import type { SyncProtocolError, SyncRowError } from "./sync-row-error.ts";
import type { SyncSessionRuntime } from "./sync-session-runtime.ts";

// Protocol errors: synced data that does not match the contract this client reads (ADR-0090).

export function reportProtocolError(
  runtime: SyncSessionRuntime,
  error: SyncRowError,
  source: SyncProtocolError["source"],
): void {
  const { collection, entityId, path, cause } = error;
  runtime.options.onProtocolError?.({
    source,
    collection,
    entityId,
    path,
    contractVersion: runtime.options.contractVersion ?? null,
    cause,
  });
  runtime.setStatus("error");
}

/**
 * Stops the live sync after the Service sent unreadable data. The cursor stays before that data and
 * the replica keeps its last valid rows, so an explicit `reconnect()` or a reload asks for it again.
 */
export function failProtocol(runtime: SyncSessionRuntime, error: SyncRowError): void {
  if (runtime.closed || runtime.revoked || runtime.halt === "upgrade_required") return;
  runtime.halt = "protocol_error";
  runtime.clearTimers();
  runtime.snapshotBuffer = null;
  runtime.snapshotSeenIds = null;
  const socket = runtime.activeSocket;
  runtime.activeSocket = null;
  runtime.activeRpcClient = null;
  runtime.reportProtocolError(error, "service");
  runtime.rejectReady(error);
  try {
    socket?.close(1000, "protocol_error");
  } catch {
    // Ignore close errors on an already-closing socket.
  }
}
