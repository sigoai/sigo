import type { SyncMutateInput, SyncMutateOutput } from "./protocol.ts";
import {
  classifySyncMutationRejection,
  type PersistedOutboxEntry,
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
  // Storage accepted the write. A failed tally cannot turn it into a failed mutation.
  const count = await outboxStore.count().catch(() => runtime.pendingCount + 1);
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
  const { connection } = runtime;
  if (!connection?.client) {
    throw new Error("Sync session is not connected.");
  }
  return untilLost(connection.client.mutate(input), connection.controller.signal);
}

function canDrainOutbox(runtime: SyncSessionRuntime): boolean {
  return (
    !runtime.options.outbox &&
    !runtime.closed &&
    !runtime.revoked &&
    runtime.leader &&
    runtime.status === "synced" &&
    runtime.connection?.client != null &&
    !isBrowserOffline()
  );
}

function retryDrain(runtime: SyncSessionRuntime, delay: number) {
  if (!canDrainOutbox(runtime) || runtime.retryDrainTimer !== null) return;
  runtime.retryDrainTimer = setTimeout(() => {
    runtime.retryDrainTimer = null;
    void runtime.drainOutbox();
  }, delay);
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
    let entries: PersistedOutboxEntry[] = [];
    while (canDrainOutbox(runtime)) {
      // A new write or a peer tab may change FIFO order. Otherwise consume
      // the current batch without reading and decoding every row again.
      if (entries.length === 0 || runtime.drainRequested) {
        runtime.drainRequested = false;
        try {
          entries = await runtime.outboxStore.list();
        } catch {
          retryDrain(runtime, 1_000);
          break;
        }
        if (!canDrainOutbox(runtime)) break;
        runtime.setPendingCount(entries.length);
      }
      const now = Date.now();
      const nextEntry = entries.shift();
      if (!nextEntry) break;
      const recovery = runtime.options.transport.recovery;
      if (
        recovery &&
        (recovery.resetting ||
          nextEntry.recoveryGeneration !== recovery.generation ||
          nextEntry.contractVersion !== runtime.options.contractVersion)
      )
        break;
      const socket = runtime.connection?.socket;
      // Once the outbox entry is gone there is nothing left to retry. Only leaving the
      // session or restoring a different generation can invalidate its settlement.
      const canSettle = () =>
        !runtime.closed &&
        !runtime.revoked &&
        !recovery?.resetting &&
        (!recovery || recovery.generation === nextEntry.recoveryGeneration);
      if (nextEntry.nextAttemptAt > now) {
        retryDrain(runtime, Math.max(10, nextEntry.nextAttemptAt - now));
        break;
      }

      const input: SyncMutateInput = {
        mutationId: nextEntry.mutationId,
        type: nextEntry.type,
        payload: nextEntry.payload,
      };

      try {
        const ack = await runtime.sendOverSocket(input);
        if (runtime.closed || runtime.revoked || socket !== runtime.connection?.socket) break;
        const changes = ack.deduplicated && ack.seq <= runtime.seq ? [] : ack.changes;
        runtime.applyMutationAck(nextEntry.mutationId, changes);
        await Promise.all(changes.map((change) => storeDelta(runtime, change.seq, change)));
        if (runtime.closed || runtime.revoked || socket !== runtime.connection?.socket) break;
        await runtime.outboxStore.remove(nextEntry.mutationId);
        if (!canSettle()) break;
        const remaining = Math.max(entries.length, runtime.pendingCount - 1);
        runtime.seq = Math.max(runtime.seq, ack.seq);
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
        if (runtime.closed || runtime.revoked || socket !== runtime.connection?.socket) break;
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
          try {
            await (runtime.options.archiveRejectedTypes?.has(rejection.type)
              ? runtime.outboxStore.archive(rejection)
              : runtime.outboxStore.remove(nextEntry.mutationId));
          } catch {
            // The rejected entry is still durable. Retry its settlement before moving on.
            retryDrain(runtime, 1_000);
            break;
          }
          if (!canSettle()) break;
          const remaining = Math.max(entries.length, runtime.pendingCount - 1);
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
        const nextAttemptAt = await runtime.outboxStore
          .recordRetry(nextEntry.mutationId, errObj)
          .catch(() => Date.now() + 1_000);
        retryDrain(runtime, Math.max(25, nextAttemptAt - Date.now()));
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
      runtime.connection?.client
    ) {
      runtime.drainRequested = false;
      void runtime.drainOutbox();
    } else {
      runtime.checkIdleWaiters();
    }
  }
}
