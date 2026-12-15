import {
  LEGACY_TASK_MOVE_MESSAGE,
  upgradeWorkspaceOutboxMutation,
} from "../contract/replica-upgrade.ts";
import type { WorkspaceMutateInput, WorkspaceMutateOutput } from "../sync-contract.ts";
import {
  classifyWorkspaceMutationRejection,
  type WorkspaceClientMutateInput,
  WorkspaceSyncMutationRejectedError,
} from "./workspace-sync-outbox.ts";
import type { SyncSessionRuntime } from "./workspace-sync-session-runtime.ts";
import { isBrowserOffline } from "./workspace-sync-transport.ts";

// Draining the persistent outbox over the live sync socket, with rejection, retry, and idle reporting.

export async function enqueuePersistentMutation(
  runtime: SyncSessionRuntime,
  input: WorkspaceClientMutateInput,
): Promise<WorkspaceMutateOutput> {
  // Built-in persistent `@tanstack/offline-transactions` outbox.
  const { outboxStore, localReady } = runtime;
  const optimisticOps = input.optimistic ?? [];
  const attached = runtime.mutationWaiters.get(input.mutationId);
  if (attached) return attached.promise;
  // New writes apply their preview synchronously. A resumed write already has the
  // original overlay in its FIFO position from local hydration.
  if (!input.resume) runtime.applyOptimisticOps(input.mutationId, optimisticOps);
  let resolve!: (ack: WorkspaceMutateOutput) => void;
  let reject!: (error: Error) => void;
  const completion = new Promise<WorkspaceMutateOutput>((resolvePromise, rejectPromise) => {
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
        throw new WorkspaceSyncMutationRejectedError(existing);
      }
      if (existing || runtime.mutationWaiters.get(input.mutationId) !== waiter) {
        if (runtime.leader) void runtime.drainOutbox();
        return completion;
      }
    }
    const inserted = await outboxStore.enqueue(input);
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
  input: WorkspaceMutateInput,
): Promise<WorkspaceMutateOutput> {
  if (!runtime.activeRpcClient) {
    throw new Error("Workspace sync session is not connected.");
  }
  return runtime.activeRpcClient.mutate(input);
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
      runtime.setPendingCount(entries.length);
      if (entries.length === 0) break;

      const now = Date.now();
      const nextEntry = entries[0];
      if (!nextEntry) break;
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

      const originalInput: WorkspaceMutateInput = {
        mutationId: nextEntry.mutationId,
        type: nextEntry.type,
        payload: nextEntry.payload,
      };

      const wireInput = upgradeWorkspaceOutboxMutation(originalInput);
      try {
        if (wireInput === null) {
          throw new WorkspaceSyncMutationRejectedError({
            ...originalInput,
            code: "INVALID_MUTATION",
            reason: LEGACY_TASK_MOVE_MESSAGE,
          });
        }
        const ack = await runtime.sendOverSocket(wireInput);
        const changes = ack.deduplicated && ack.seq <= runtime.seq ? [] : ack.changes;
        runtime.applyMutationAck(nextEntry.mutationId, changes);
        for (const change of changes) {
          const { storage } = runtime;
          if (storage) {
            const deltaSeq = change.seq;
            await runtime.enqueueStorageWrite(() => storage.saveDelta({ seq: deltaSeq, change }));
          }
        }
        await runtime.outboxStore.remove(nextEntry.mutationId);
        if (ack.seq > runtime.seq) {
          runtime.seq = ack.seq;
        }
        const remaining = await runtime.outboxStore.count();
        runtime.setPendingCount(remaining);
        runtime.tabCoordinator?.broadcast({
          type: "outbox_settled",
          senderId: runtime.tabCoordinator.tabId,
          mutationId: nextEntry.mutationId,
          mutationType: originalInput.type,
          ack,
          pendingCount: remaining,
        });
        const waiter = runtime.mutationWaiters.get(nextEntry.mutationId);
        if (waiter) {
          runtime.mutationWaiters.delete(nextEntry.mutationId);
          waiter.resolve(ack);
        }
        runtime.notifySession();
        runtime.notifyMutationAcknowledged(originalInput.type, ack);
      } catch (error) {
        const rejection = classifyWorkspaceMutationRejection(error, {
          mutationId: nextEntry.mutationId,
          type: nextEntry.type,
          payload: nextEntry.payload,
        });
        if (rejection) {
          runtime.clearOptimisticEverywhere(nextEntry.mutationId);
          if (wireInput === null) await runtime.outboxStore.archive(rejection);
          else await runtime.outboxStore.remove(nextEntry.mutationId);
          const remaining = await runtime.outboxStore.count();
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
            waiter.reject(new WorkspaceSyncMutationRejectedError(rejection));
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
