import { WORKSPACE_RESTORE_WINDOW_MS } from "../contract.ts";
import type { WorkspaceChangeRecord } from "../sync-contract.ts";
import {
  alarmRowSchema,
  deleteAlarmTx,
  emitChangeTx,
  ENTITY_PURGE_ALARM_PREFIX,
  ENTITY_PURGE_RETRY_MS,
  entityPurgeAlarmOwner,
  entityPurgeTargetSchema,
  KERNEL_PURGE_ALARM_OWNER,
  nextCounterTx,
  pruneExpiredRetentionTx,
  readMeta,
  scheduleNextRetentionAlarmTx,
  setAlarmTx,
} from "./workspace-store-kernel-sql.ts";
import type {
  WorkspaceEntityLifecycleEvent,
  WorkspaceHookContext,
  WorkspaceStoreKernelRuntime,
  WorkspaceSystemTxContext,
} from "./workspace-store-kernel-types.ts";

// Post-commit lifecycle: hook context, durable alarm sync, entity lifecycle dispatch, Workspace purge,
// and the scheduled alarm handler (ADR-0052, ADR-0059).

export function createHookContext(
  runtime: WorkspaceStoreKernelRuntime,
  now: number,
): WorkspaceHookContext {
  const workspaceId = readMeta(runtime.store, "workspace_id") ?? "";
  const workspaceKey = readMeta(runtime.store, "workspace_key") ?? "";
  return {
    workspaceId,
    workspaceKey,
    now,
    store: runtime.store,
    rooms: runtime.rooms,
    runSystemTransaction: async <T>(fn: (txCtx: WorkspaceSystemTxContext) => T): Promise<T> => {
      const emittedChanges: WorkspaceChangeRecord[] = [];
      const lifecycleEvents: WorkspaceEntityLifecycleEvent[] = [];
      let alarmTouched = false;
      const result = runtime.store.transaction((tx) => {
        const txCtx: WorkspaceSystemTxContext = {
          workspaceId,
          workspaceKey,
          now,
          tx,
          nextCounter: (name) => nextCounterTx(tx, name),
          clearProjectReferences: (projectId) => {
            for (const mod of runtime.modules) mod.onClearProjectReferences?.(txCtx, projectId);
          },
          redactMutationResult: (mutationType, operationId, replacement, exceptMutationId) => {
            tx.run(
              `UPDATE ws_mutations SET result_json = ?, changes_json = '[]'
               WHERE mutation_type = ? AND json_extract(result_json, '$.operationId') = ?
                 AND mutation_id IS NOT ?`,
              JSON.stringify(replacement),
              mutationType,
              operationId,
              exceptMutationId,
            );
          },
          emitChange: (change) => {
            const record = emitChangeTx(tx, null, now, change);
            emittedChanges.push(record);
            return record;
          },
          emitLifecycleEvent: (event) => {
            lifecycleEvents.push(event);
            if (event.kind === "entity_purged") {
              alarmTouched = true;
              setAlarmTx(tx, entityPurgeAlarmOwner(event), now + ENTITY_PURGE_RETRY_MS);
            }
          },
          scheduleAlarm: (owner, atMs) => {
            alarmTouched = true;
            setAlarmTx(tx, owner, atMs);
          },
          cancelAlarm: (owner) => {
            alarmTouched = true;
            deleteAlarmTx(tx, owner);
          },
        };
        const out = fn(txCtx);
        if (emittedChanges.length > 0) {
          alarmTouched = true;
          scheduleNextRetentionAlarmTx(
            tx,
            runtime.changeLogRetentionMs,
            runtime.mutationRetentionMs,
          );
        }
        return out;
      });
      if (alarmTouched) await runtime.syncDurableAlarm();
      if (emittedChanges.length > 0) runtime.onBroadcastChanges?.(emittedChanges);
      await dispatchEntityLifecycleEvents(runtime, lifecycleEvents, now);
      return result;
    },
    scheduleAlarm: async (owner, atMs) => {
      runtime.store.transaction((tx) => setAlarmTx(tx, owner, atMs));
      await runtime.syncDurableAlarm();
    },
    cancelAlarm: async (owner) => {
      runtime.store.transaction((tx) => deleteAlarmTx(tx, owner));
      await runtime.syncDurableAlarm();
    },
  };
}

export async function syncDurableAlarm(runtime: WorkspaceStoreKernelRuntime): Promise<void> {
  if (!runtime.alarmScheduler) return;
  const raw = runtime.store.get(
    "SELECT owner, scheduled_at FROM ws_alarms ORDER BY scheduled_at ASC LIMIT 1",
  );
  if (!raw) {
    await runtime.alarmScheduler.deleteAlarm();
    return;
  }
  const next = alarmRowSchema.parse(raw);
  await runtime.alarmScheduler.setAlarm(next.scheduled_at);
}

export async function dispatchEntityLifecycleEvents(
  runtime: WorkspaceStoreKernelRuntime,
  events: readonly WorkspaceEntityLifecycleEvent[],
  now: number,
): Promise<void> {
  if (events.length === 0) return;
  const hookCtx = runtime.createHookContext(now);
  for (const event of events) {
    if (event.kind === "entity_purged") {
      await dispatchEntityPurge(runtime, hookCtx, event);
      continue;
    }
    for (const mod of runtime.modules) {
      if (!mod.hooks) continue;
      if (event.kind === "entity_deleted") {
        await mod.hooks.onEntityDeleted?.(hookCtx, {
          entityType: event.entityType,
          entityId: event.entityId,
          actorAccountId: event.actorAccountId,
        });
      } else if (event.kind === "entity_restored") {
        await mod.hooks.onEntityRestored?.(hookCtx, {
          entityType: event.entityType,
          entityId: event.entityId,
          actorAccountId: event.actorAccountId,
        });
      }
    }
  }
}

export async function dispatchEntityPurge(
  runtime: WorkspaceStoreKernelRuntime,
  ctx: WorkspaceHookContext,
  target: Pick<WorkspaceEntityLifecycleEvent, "entityType" | "entityId">,
): Promise<void> {
  const { entityId, entityType } = target;
  try {
    for (const mod of runtime.modules) {
      await mod.hooks?.onEntityPurged?.(ctx, { entityId, entityType });
    }
  } catch (error) {
    console.warn("Workspace entity purge cleanup will retry", { entityType, entityId, error });
    return;
  }
  await ctx.cancelAlarm(entityPurgeAlarmOwner(target));
}

/** Permanently purges the Workspace's DO storage after invoking `onWorkspacePurged` hooks. */
export async function purgeKernelWorkspace(runtime: WorkspaceStoreKernelRuntime): Promise<void> {
  runtime.ensureMigrated();
  const now = runtime.now();
  const hookCtx = runtime.createHookContext(now);
  for (const mod of runtime.modules) {
    await mod.hooks?.onWorkspacePurged?.(hookCtx);
  }
  await runtime.onCloseAllSockets?.("workspace_purged");
  await runtime.onPurgeStorage?.();
}

/** Handles scheduled alarms: Workspace 7-day purge and any content-module alarms. */
export async function handleKernelAlarm(runtime: WorkspaceStoreKernelRuntime): Promise<void> {
  runtime.ensureMigrated();
  const now = runtime.now();
  const dueRows = runtime.store
    .all("SELECT owner, scheduled_at FROM ws_alarms WHERE scheduled_at <= ?", now)
    .map((raw) => alarmRowSchema.parse(raw));

  const deletedAtRaw = readMeta(runtime.store, "deleted_at");
  if (deletedAtRaw !== undefined && dueRows.some((row) => row.owner === KERNEL_PURGE_ALARM_OWNER)) {
    const deletedAt = Number.parseInt(deletedAtRaw, 10);
    if (Number.isFinite(deletedAt) && now >= deletedAt + WORKSPACE_RESTORE_WINDOW_MS) {
      await purgeKernelWorkspace(runtime);
      return;
    }
  }

  const purgeRetries: { entityType: string; entityId: string }[] = [];
  runtime.store.transaction((tx) => {
    for (const row of dueRows) {
      if (row.owner.startsWith(ENTITY_PURGE_ALARM_PREFIX)) {
        const [entityType, entityId] = entityPurgeTargetSchema.parse(
          JSON.parse(row.owner.slice(ENTITY_PURGE_ALARM_PREFIX.length)),
        );
        purgeRetries.push({ entityType, entityId });
        setAlarmTx(tx, row.owner, now + ENTITY_PURGE_RETRY_MS);
      } else {
        deleteAlarmTx(tx, row.owner);
      }
    }
    pruneExpiredRetentionTx(tx, now, runtime.changeLogRetentionMs, runtime.mutationRetentionMs);
  });

  await runtime.syncDurableAlarm();
  const hookCtx = runtime.createHookContext(now);
  for (const target of purgeRetries) await dispatchEntityPurge(runtime, hookCtx, target);
  for (const mod of runtime.modules) {
    await mod.onAlarm?.(hookCtx);
  }

  await runtime.syncDurableAlarm();
}
