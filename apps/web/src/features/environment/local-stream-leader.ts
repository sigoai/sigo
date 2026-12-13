import {
  clientTransportScopeSchema,
  environmentDirectorySchema,
  localCoreStatusSchema,
  machineTargetStatusSchema,
} from "@sigo/environment/contract";
import { z } from "zod";

// Multiple local browser tabs share a single `/api/environment/stream` (SIGO-262):
// Elects a single Leader under the same origin via `navigator.locks` to hold 1 stream connection, preserving
// the HTTP/1.1 6-connection pool, and broadcasts live state to all Followers via `BroadcastChannel` to eliminate `/api/terminals` polling.

const sharedProjectionSchema = z.object({
  revision: z.number().int().positive(),
  generation: z.number().int().nonnegative(),
  directory: environmentDirectorySchema,
  localCore: localCoreStatusSchema,
  machines: z.array(machineTargetStatusSchema).readonly(),
});

const sharedLocalProjectionStateSchema = z.object({
  status: z.enum(["connecting", "ready", "error", "local_unauthorized"]),
  transportScope: clientTransportScopeSchema,
  coreUnavailable: z.boolean(),
  projection: sharedProjectionSchema.optional(),
  updatedAt: z.number().int().nonnegative(),
  errorUpdatedAt: z.number().int().nonnegative(),
  disconnectedAt: z.number().int().nonnegative(),
  errorMessage: z.string().nullable(),
  updateAction: z.enum(["update_client", "update_daemon"]).optional(),
  daemonVersion: z.string().optional(),
  streamDisconnected: z.boolean(),
  retryAttempt: z.number().int().nonnegative(),
  nextRetryAt: z.number().int().nonnegative().nullable(),
  recoveries: z.number().int().nonnegative(),
});

const sharedStateSchema = sharedLocalProjectionStateSchema.extend({
  kind: z.literal("state"),
});

const coordinatorMessageSchema = z.discriminatedUnion("kind", [
  sharedStateSchema,
  z.object({ kind: z.literal("sync") }),
  z.object({ kind: z.literal("reconnect") }),
]);

export type SharedLocalProjectionState = z.infer<typeof sharedLocalProjectionStateSchema>;

export interface LocalStreamCoordinator {
  broadcast(state: SharedLocalProjectionState): void;
  requestReconnect(): void;
  dispose(): void;
}

export interface LocalStreamCoordinatorCallbacks {
  onBecomeLeader(signal: AbortSignal): void;
  onRemoteState(state: SharedLocalProjectionState): void;
  onReconnectRequest(): void;
  getCurrentState(): SharedLocalProjectionState | undefined;
}

/** Whether the current browser environment supports same-origin multi-tab leader election for shared streams. */
export function supportsLocalStreamCoordinator(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.locks) &&
    typeof BroadcastChannel !== "undefined"
  );
}

function postChannel(channel: BroadcastChannel, payload: unknown): void {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel only broadcasts within the same origin and accepts one argument.
  channel.postMessage(payload);
}

/**
 * Starts same-origin single-leader stream coordination for a local browser's `environmentId`:
 * - The tab holding the exclusive lock acts as Leader, running the single `/api/environment/stream` and broadcasting state;
 * - Remaining tabs act as Followers, receiving live state only via `BroadcastChannel` without consuming HTTP/1.1 connections;
 * - When the Leader closes or enters bfcache (`pagehide`), it releases the lock immediately so another tab takes over seamlessly.
 */
export function startLocalStreamCoordinator(
  environmentId: string,
  callbacks: LocalStreamCoordinatorCallbacks,
): LocalStreamCoordinator {
  const channel = new BroadcastChannel(`sigo:env-stream:${environmentId}`);
  const lockName = `sigo:env-stream-leader:${environmentId}`;
  let disposed = false;
  let leader = false;
  let leadership: AbortController | undefined;
  let acquireAbort: AbortController | undefined;

  function releaseLeadership(): void {
    leader = false;
    leadership?.abort();
    leadership = undefined;
    acquireAbort?.abort();
    acquireAbort = undefined;
  }

  function requestLeadership(): void {
    if (disposed || acquireAbort) return;
    const attempt = new AbortController();
    acquireAbort = attempt;
    void navigator.locks
      .request(lockName, { mode: "exclusive", signal: attempt.signal }, async () => {
        if (disposed || attempt.signal.aborted) return;
        const owned = new AbortController();
        leadership = owned;
        leader = true;
        callbacks.onBecomeLeader(owned.signal);
        await new Promise<void>((resolve) => {
          owned.signal.addEventListener("abort", () => resolve(), { once: true });
        });
      })
      .catch(() => {
        // Ignore AbortError when lock contention is intentionally cancelled (on unmount or pagehide).
      });
  }

  function onMessage(event: MessageEvent): void {
    const parsed = coordinatorMessageSchema.safeParse(event.data);
    if (!parsed.success) return;
    const message = parsed.data;
    if (message.kind === "sync") {
      if (!leader) return;
      const current = callbacks.getCurrentState();
      if (current) postChannel(channel, { kind: "state", ...current });
      return;
    }
    if (message.kind === "reconnect") {
      if (leader) callbacks.onReconnectRequest();
      return;
    }
    if (!leader) {
      callbacks.onRemoteState({
        status: message.status,
        transportScope: message.transportScope,
        coreUnavailable: message.coreUnavailable,
        projection: message.projection,
        updatedAt: message.updatedAt,
        errorUpdatedAt: message.errorUpdatedAt,
        disconnectedAt: message.disconnectedAt,
        errorMessage: message.errorMessage,
        updateAction: message.updateAction,
        daemonVersion: message.daemonVersion,
        streamDisconnected: message.streamDisconnected,
        retryAttempt: message.retryAttempt,
        nextRetryAt: message.nextRetryAt,
        recoveries: message.recoveries,
      });
    }
  }

  function onPageHide(): void {
    releaseLeadership();
  }

  function onPageShow(): void {
    if (!disposed) {
      requestLeadership();
      postChannel(channel, { kind: "sync" });
    }
  }

  channel.addEventListener("message", onMessage);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);

  requestLeadership();
  postChannel(channel, { kind: "sync" });

  return {
    broadcast(state) {
      if (!disposed && leader) {
        postChannel(channel, { kind: "state", ...state });
      }
    },
    requestReconnect() {
      if (disposed) return;
      if (leader) callbacks.onReconnectRequest();
      else postChannel(channel, { kind: "reconnect" });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      releaseLeadership();
      channel.removeEventListener("message", onMessage);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      channel.close();
    },
  };
}
