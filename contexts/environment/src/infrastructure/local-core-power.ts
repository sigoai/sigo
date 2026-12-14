import type { CorePowerEventKind } from "../contract.ts";
import type { CoreLogRecordInput } from "./core-log.ts";
import type { ManagedCoreEntry } from "./local-core-manager-types.ts";

export interface CorePowerHost {
  isClosed(): boolean;
  suspended(): boolean;
  setSuspended(value: boolean): void;
  entries(): IterableIterator<ManagedCoreEntry>;
  clearReconnectTimer(entry: ManagedCoreEntry): void;
  emitDiagnostic(event: CoreLogRecordInput): void;
  attemptReconnect(entry: ManagedCoreEntry, countAttempt: boolean): Promise<void>;
}

/**
 * Handle system suspend/resume power events reported by the desktop main process:
 * - `suspend`: pause all heartbeats and backoff timers without counting consecutive failures.
 * - `resume`: clear sleep backoff penalties and immediately probe all managed local core sessions.
 */
export async function notifyPower(
  host: CorePowerHost,
  event: CorePowerEventKind,
  _at: number,
): Promise<"suspended" | "probing" | "idle"> {
  if (host.isClosed()) return "idle";
  const activeSockets = [...host.entries()].map((entry) => entry.path);
  if (event === "suspend") {
    host.setSuspended(true);
    for (const entry of host.entries()) {
      host.clearReconnectTimer(entry);
      entry.nextRetryAt = null;
      entry.session?.pauseHeartbeat();
    }
    if (activeSockets.length > 0) {
      host.emitDiagnostic({
        kind: "degraded",
        scope: "local_core",
        stage: "heartbeat",
        code: "power_suspend",
        outcome: "suspended",
        sockets: activeSockets,
      });
    }
    return "suspended";
  }

  host.setSuspended(false);
  if (activeSockets.length === 0) return "idle";

  host.emitDiagnostic({
    kind: "degraded",
    scope: "local_core",
    stage: "heartbeat",
    code: "power_resume",
    outcome: "probing",
    sockets: activeSockets,
  });

  await Promise.allSettled(
    [...host.entries()].map(async (entry) => {
      if (entry.identityLocked) return;
      const session = entry.session;
      if (session && session.state === "open") {
        const alive = await session.resumeHeartbeat({ probe: true });
        if (alive || entry.identityLocked || host.suspended() || host.isClosed()) return;
      }
      // Session already disconnected or probe failed on wake: clear pre-sleep failure penalty and immediately recheck/reconnect.
      host.clearReconnectTimer(entry);
      entry.attempt = 0;
      entry.nextRetryAt = null;
      await host.attemptReconnect(entry, false);
    }),
  );

  return "probing";
}
