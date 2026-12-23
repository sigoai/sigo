import type { SyncSessionRuntime } from "./sync-session-runtime.ts";

/** The Service refused this client's contract version (ADR-0090). */
export class SyncUpgradeRequiredError extends Error {
  /** Contract version the Service requires, or null when only the refusal itself was seen. */
  readonly requiredVersion: number | null;

  constructor(requiredVersion: number | null = null) {
    super("This version of Sigo can no longer sync. Update Sigo to continue.");
    this.name = "SyncUpgradeRequiredError";
    this.requiredVersion = requiredVersion;
  }
}

/**
 * Stops syncing until the client is updated. The local replica stays readable and the outbox keeps
 * every queued change; `mutate()` refuses new ones.
 */
export function requireUpgrade(runtime: SyncSessionRuntime, error: SyncUpgradeRequiredError): void {
  if (runtime.closed || runtime.revoked || runtime.halt === "upgrade_required") return;
  runtime.halt = "upgrade_required";
  runtime.clearTimers();
  const socket = runtime.activeSocket;
  runtime.activeSocket = null;
  runtime.activeRpcClient = null;
  runtime.setStatus("upgrade-required");
  runtime.rejectReady(error);
  try {
    socket?.close(1000, "upgrade_required");
  } catch {
    // Ignore close errors on a socket the Service is already closing.
  }
}
