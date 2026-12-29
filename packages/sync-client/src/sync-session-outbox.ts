import type { SyncMutateInput, SyncMutateOutput } from "./protocol.ts";
import {
  classifySyncMutationRejection,
  SyncMutationNotQueuedError,
  SyncMutationRejectedError,
  type SyncClientMutateInput,
} from "./sync-outbox.ts";
import { SyncRowError } from "./sync-row-error.ts";
import { storeDelta } from "./sync-session-partition.ts";
import type { SyncSessionRuntime } from "./sync-session-runtime.ts";
import { isBrowserOffline, untilLost } from "./sync-transport.ts";

// Draining the persistent outbox over the live sync socket, with rejection, retry, and idle reporting.

export async function enqueuePersistentMutation(
  runtime: SyncSessionRuntime,
  input: SyncClientMutateInput,
): Promise<SyncMutateOutput> {
  // Built-in persistent `@tanstack/offline-transactions` outbox.
  const { outboxStore, localReady } = runtime;
  const optimisticOps = input.optimistic ?? [];
  const attached = runtime.mutationWaiters.get(input.mutationId);
  if (attached) return attached.promise;
  // New writes apply their preview synchronously. A resumed write already has the
  // original overlay in its FIFO position from local hydration.
  if (!input.resume) runtime.applyOptimisticOps(input.mutationId, optimisticOps);
  let resolve!: (ack: SyncMutateOutput) => void;
  let reject!: (error: Error) => void;
  const completion = new Promise<SyncMutateOutput>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  const waiter = { promise: completion, resolve, reject };
  runtime.mutationWaiters.set(input.mutationId, waiter);
  // A tab or session can settle this write during the lookup.
  void completion.catch(() => undefined);

  try {
    if (input.resume) {
      await localReady;
      const existing = await outboxStore.find(input.mutationId);
      if (existing && "code" in existing) {
        throw new SyncMutationRejectedError(existing);
      }
      if (existing || runtime.mutationWaiters.get(input.mutationId) !== waiter) {
        if (existing) input.onQueued?.();
        if (runtime.leader) void runtime.drainOutbox();
        return completion;
      }
    }
    const inserted = await outboxStore.enqueue(input).catch((error: unknown) => {
      throw new SyncMutationNotQueuedError(error);
    });
    input.onQueued?.();
    if (!inserted || runtime.mutationWaiters.get(input.mutationId) !== waiter) {
      if (runtime.leader) void runtime.drainOutbox();
      return completion;
    }
    if (input.resume) runtime.applyOptimisticOps(input.mutationId, optimisticOps);
  } catch (error) {
    runtime.mutationWaiters.delete(input.mutationId);
    runtime.clearOptimisticEverywhere(input.mutationId);
    reject(error instanceof Error ? error : new Error(String(error)));
    return completion;
  }
  const count = await outboxStore.count();
  if (runtime.mutationWaiters.get(input.mutationId) !== waiter) return completion;
  runtime.setPendingCount(count);
  runtime.tabCoordinator?.broadcast({
    type: "outbox_enqueued",
    senderId: runtime.tabCoordinator.tabId,
    mutationId: input.mutationId,
    optimistic: [...optimisticOps],
    pendingCount: count,
  });

  if (runtime.leader) {
    void runtime.drainOutbox();
  }
  return completion;
}

export async function sendOverSocket(
  runtime: SyncSessionRuntime,
  input: SyncMutateInput,
): Promise<SyncMutateOutput> {
  if (!runtime.activeRpcClient) {
    throw new Error("Sync session is not connected.");
  }
  return untilLost(runtime.activeRpcClient.mutate(input), runtime.networkLoss.signal);
}

function canDrainOutbox(runtime: SyncSessionRuntime): boolean {
  return (
    !runtime.options.outbox &&
    !runtime.closed &&
    !runtime.revoked &&
    runtime.leader &&
    runtime.status === "synced" &&
    runtime.activeRpcClient !== null &&
    !isBrowserOffline()
  );
}

export async function drainOutbox(runtime: SyncSessionRuntime): Promise<void> {
  if (!canDrainOutbox(runtime)) {
    return;
  }
  if (runtime.draining) {
    runtime.drainRequested = true;
    return;
  }
  runtime.draining = true;
  try {
    while (canDrainOutbox(runtime)) {
      runtime.drainRequested = false;
      const entries = await runtime.outboxStore.list();
      if (!canDrainOutbox(runtime)) break;
      runtime.setPendingCount(entries.length);
      if (entries.length === 0) break;

      const now = Date.now();
      const nextEntry = entries[0];
      if (!nextEntry) break;
      const recovery = runtime.options.transport.recovery;
      if (
        recovery &&
        (recovery.resetting ||
          nextEntry.recoveryGeneration !== recovery.generation ||
          nextEntry.contractVersion !== runtime.options.contractVersion)
      )
        break;
      const socket = runtime.activeSocket;
      if (nextEntry.nextAttemptAt > now) {
        if (runtime.retryDrainTimer === null) {
          runtime.retryDrainTimer = setTimeout(
            () => {
              runtime.retryDrainTimer = null;
              void runtime.drainOutbox();
            },
            Math.max(10, nextEntry.nextAttemptAt - now),
          );
        }
        break;
      }

      const input: SyncMutateInput = {
        mutationId: nextEntry.mutationId,
        type: nextEntry.type,
        payload: nextEntry.payload,
      };

      try {
        const ack = await runtime.sendOverSocket(input);
        if (runtime.closed || runtime.revoked || socket !== runtime.activeSocket) break;
        const changes = ack.deduplicated && ack.seq <= runtime.seq ? [] : ack.changes;
        runtime.applyMutationAck(nextEntry.mutationId, changes);
        await Promise.all(changes.map((change) => storeDelta(runtime, change.seq, change)));
        if (runtime.closed || runtime.revoked || socket !== runtime.activeSocket) break;
        await runtime.outboxStore.remove(nextEntry.mutationId);
        if (socket !== runtime.activeSocket) break;
        if (ack.seq > runtime.seq) {
          runtime.seq = ack.seq;
        }
        const remaining = await runtime.outboxStore.count();
        if (socket !== runtime.activeSocket) break;
        runtime.setPendingCount(remaining);
        runtime.tabCoordinator?.broadcast({
          type: "outbox_settled",
          senderId: runtime.tabCoordinator.tabId,
          mutationId: nextEntry.mutationId,
          mutationType: input.type,
          ack,
          pendingCount: remaining,
        });
        const waiter = runtime.mutationWaiters.get(nextEntry.mutationId);
        if (waiter) {
          runtime.mutationWaiters.delete(nextEntry.mutationId);
          waiter.resolve(ack);
        }
        runtime.notifySession();
        runtime.notifyMutationAcknowledged(input.type, ack);
      } catch (error) {
        if (runtime.closed || runtime.revoked || socket !== runtime.activeSocket) break;
        if (error instanceof SyncRowError) {
          // The Service committed this write but returned rows this client cannot read. Keep the
          // entry: replaying it is idempotent once a readable sync succeeds.
          runtime.failProtocol(error);
          break;
        }
        const rejection = classifySyncMutationRejection(
          runtime.options.permanentRejectionCodes,
          error,
          input,
        );
        if (rejection) {
          runtime.clearOptimisticEverywhere(nextEntry.mutationId);
          await (runtime.options.archiveRejectedTypes?.has(rejection.type)
            ? runtime.outboxStore.archive(rejection)
            : runtime.outboxStore.remove(nextEntry.mutationId));
          const remaining = await runtime.outboxStore.count();
          if (socket !== runtime.activeSocket) break;
          runtime.setPendingCount(remaining);
          runtime.tabCoordinator?.broadcast({
            type: "outbox_rejected",
            senderId: runtime.tabCoordinator.tabId,
            rejection,
            pendingCount: remaining,
          });
          runtime.emitRejection(rejection);
          const waiter = runtime.mutationWaiters.get(nextEntry.mutationId);
          if (waiter) {
            runtime.mutationWaiters.delete(nextEntry.mutationId);
            waiter.reject(new SyncMutationRejectedError(rejection));
          }
          runtime.notifySession();
          continue;
        }

        // Transient network/transport error: keep entry in outbox and retry after backoff or reconnect.
        const errObj = error instanceof Error ? error : new Error(String(error));
        const nextAttemptAt = await runtime.outboxStore.recordRetry(nextEntry.mutationId, errObj);
        if (
          runtime.status === "synced" &&
          !runtime.closed &&
          !runtime.revoked &&
          runtime.retryDrainTimer === null
        ) {
          runtime.retryDrainTimer = setTimeout(
            () => {
              runtime.retryDrainTimer = null;
              void runtime.drainOutbox();
            },
            Math.max(25, nextAttemptAt - Date.now()),
          );
        }
        break;
      }
    }
  } finally {
    runtime.draining = false;
    if (
      runtime.drainRequested &&
      !runtime.closed &&
      !runtime.revoked &&
      runtime.leader &&
      runtime.status === "synced" &&
      runtime.activeRpcClient
    ) {
      runtime.drainRequested = false;
      void runtime.drainOutbox();
    } else {
      runtime.checkIdleWaiters();
    }
  }
}
