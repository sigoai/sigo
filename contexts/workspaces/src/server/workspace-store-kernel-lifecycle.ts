import { WORKSPACE_RESTORE_WINDOW_MS } from "../contract.ts";
import {
  ENTITY_PURGE_ALARM_PREFIX,
  ENTITY_PURGE_RETRY_MS,
  entityPurgeAlarmOwner,
  entityPurgeTargetSchema,
  KERNEL_PURGE_ALARM_OWNER,
  nextCounterTx,
  readMeta,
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
      const lifecycleEvents: WorkspaceEntityLifecycleEvent[] = [];
      const result = await runtime.sync.write(now, (context) => {
        const txCtx: WorkspaceSystemTxContext = {
          ...context,
          workspaceId,
          workspaceKey,
          nextCounter: (name) => nextCounterTx(context.tx, name),
          clearProjectReferences: (projectId) => {
            for (const mod of runtime.modules) mod.onClearProjectReferences?.(txCtx, projectId);
          },
          syncTextReferences: (text) => {
            for (const mod of runtime.modules) mod.onSyncTextReferences?.(txCtx, text);
          },
          emitLifecycleEvent: (event) => {
            lifecycleEvents.push(event);
            if (event.kind === "entity_purged") {
              context.scheduleAlarm(entityPurgeAlarmOwner(event), now + ENTITY_PURGE_RETRY_MS);
            }
          },
        };
        return fn(txCtx);
      });
      await dispatchEntityLifecycleEvents(runtime, lifecycleEvents, now);
      return result;
    },
    scheduleAlarm: (owner, atMs) =>
      runtime.sync.write(now, (context) => context.scheduleAlarm(owner, atMs)),
    cancelAlarm: (owner) => runtime.sync.write(now, (context) => context.cancelAlarm(owner)),
  };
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
  const dueRows = runtime.sync.dueAlarms(now);

  const deletedAtRaw = readMeta(runtime.store, "deleted_at");
  if (deletedAtRaw !== undefined && dueRows.some((row) => row.owner === KERNEL_PURGE_ALARM_OWNER)) {
    const deletedAt = Number.parseInt(deletedAtRaw, 10);
    if (Number.isFinite(deletedAt) && now >= deletedAt + WORKSPACE_RESTORE_WINDOW_MS) {
      await purgeKernelWorkspace(runtime);
      return;
    }
  }

  const purgeRetries: { entityType: string; entityId: string }[] = [];
  await runtime.sync.processAlarms(now, dueRows, ({ owner }) => {
    if (!owner.startsWith(ENTITY_PURGE_ALARM_PREFIX)) return undefined;
    const [entityType, entityId] = entityPurgeTargetSchema.parse(
      JSON.parse(owner.slice(ENTITY_PURGE_ALARM_PREFIX.length)) as unknown,
    );
    purgeRetries.push({ entityType, entityId });
    return now + ENTITY_PURGE_RETRY_MS;
  });

  const hookCtx = runtime.createHookContext(now);
  for (const target of purgeRetries) await dispatchEntityPurge(runtime, hookCtx, target);
  const dueOwners = new Set(dueRows.map((row) => row.owner));
  for (const mod of runtime.modules) {
    await mod.onAlarm?.(hookCtx, dueOwners);
  }

  await runtime.sync.syncDurableAlarm();
}
