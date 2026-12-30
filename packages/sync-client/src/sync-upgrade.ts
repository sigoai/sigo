import type { SyncSessionRuntime } from "./sync-session-runtime.ts";
import { disconnect } from "./sync-transport.ts";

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
 * Whether the Service is the older side: Desktop is released before the Service (ADR-0090), so for a
 * while a new client meets a Service that does not know its version yet. A refusal without a version
 * leaves the last answer standing.
 */
function isServiceBehind(runtime: SyncSessionRuntime, error: SyncUpgradeRequiredError): boolean {
  const { contractVersion } = runtime.options;
  if (error.requiredVersion === null) return runtime.status === "service-behind";
  return contractVersion !== undefined && error.requiredVersion < contractVersion;
}

/**
 * The Service refused this client. An older client stops syncing until it is updated: the local
 * replica stays readable and the outbox keeps every queued change; `mutate()` refuses new ones. A
 * client that is newer than the Service works on as if offline, and asks again until the Service is
 * updated.
 */
export function requireUpgrade(runtime: SyncSessionRuntime, error: SyncUpgradeRequiredError): void {
  if (runtime.closed || runtime.revoked || runtime.halt === "upgrade_required") return;
  const behind = isServiceBehind(runtime, error);
  if (!behind) {
    runtime.halt = "upgrade_required";
    runtime.clearTimers();
  }
  disconnect(runtime, "upgrade_required");
  runtime.setStatus(behind ? "service-behind" : "upgrade-required");
  runtime.rejectReady(error);
  if (behind) runtime.scheduleReconnect();
}
