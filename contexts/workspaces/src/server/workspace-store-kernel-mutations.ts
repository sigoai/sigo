import type { WorkspaceMutateOutput, WorkspaceChangeRecord } from "../sync-contract.ts";
import {
  changeRecordListSchema,
  emitChangeTx,
  entityPurgeAlarmOwner,
  ENTITY_PURGE_RETRY_MS,
  mutationRowSchema,
  nextCounterTx,
  pruneExpiredRetentionTx,
  readIntMeta,
  readMeta,
  rosterRowSchema,
  setAlarmTx,
  deleteAlarmTx,
} from "./workspace-store-kernel-sql.ts";
import {
  WorkspaceStoreError,
  type WorkspaceEntityLifecycleEvent,
  type WorkspaceMutationContext,
  type WorkspaceStoreKernelRuntime,
} from "./workspace-store-kernel-types.ts";

// Mutation execution: one content-module mutation in one SQLite transaction with membership checks,
// `mutationId` idempotency, change logging, retention pruning, and post-commit dispatch.

/**
 * Executes a single content-module mutation inside one SQLite transaction:
 * checks live Workspace + membership + role, deduplicates by `mutationId`, invokes the handler,
 * records `ws_mutations`, commits, then dispatches post-commit lifecycle hooks and broadcasts.
 */
export async function executeWorkspaceMutation(
  runtime: WorkspaceStoreKernelRuntime,
  input: {
    readonly accountId: string;
    readonly mutationId: string;
    readonly type: string;
    readonly payload: unknown;
    readonly internal?: boolean;
    readonly excludeSocketId?: string | undefined;
  },
): Promise<WorkspaceMutateOutput> {
  runtime.ensureMigrated();
  const now = runtime.now();

  const committed = runtime.store.transaction((tx) => {
    const workspaceId = readMeta(tx, "workspace_id");
    const deletedAt = readMeta(tx, "deleted_at");
    if (!workspaceId || deletedAt !== undefined) {
      throw new WorkspaceStoreError("NOT_FOUND", "Workspace not found.");
    }
    const memberRaw = tx.get(
      "SELECT account_id, role, display_name FROM ws_roster WHERE account_id = ?",
      input.accountId,
    );
    if (!memberRaw) {
      throw new WorkspaceStoreError("NOT_FOUND", "Workspace not found.");
    }
    const actorRow = rosterRowSchema.parse(memberRaw);
    const actorRole = actorRow.role;
    const actorName = actorRow.display_name ?? null;
    if (actorRole === "guest") {
      throw new WorkspaceStoreError("GUEST_READ_ONLY", "Guests have read-only access.");
    }

    if (!input.internal && input.mutationId.startsWith("room:")) {
      throw new WorkspaceStoreError("INVALID_MUTATION", "This mutation ID is reserved for rooms.");
    }
    // Idempotency check by mutationId.
    const existingRaw = tx.get(
      "SELECT seq, result_json, changes_json FROM ws_mutations WHERE mutation_id = ?",
      input.mutationId,
    );
    if (existingRaw) {
      const existing = mutationRowSchema.parse(existingRaw);
      const parsedChanges = changeRecordListSchema.safeParse(
        JSON.parse(existing.changes_json) as unknown,
      );
      return {
        output: {
          mutationId: input.mutationId,
          seq: existing.seq,
          result: JSON.parse(existing.result_json) as unknown,
          changes: parsedChanges.success ? parsedChanges.data : ([] as WorkspaceChangeRecord[]),
          deduplicated: true,
        },
        lifecycleEvents: [] as WorkspaceEntityLifecycleEvent[],
        alarmTouched: false,
      };
    }

    const handler = runtime.mutationHandlers.get(input.type);
    if (!handler) {
      throw new WorkspaceStoreError("INVALID_MUTATION", `Unknown mutation type: ${input.type}`);
    }

    const workspaceKey = readMeta(tx, "workspace_key") ?? "";
    const emittedChanges: WorkspaceChangeRecord[] = [];
    const lifecycleEvents: WorkspaceEntityLifecycleEvent[] = [];
    let alarmTouched = false;

    const ctx: WorkspaceMutationContext = {
      workspaceId,
      workspaceKey,
      actorAccountId: input.accountId,
      actorRole,
      actorName,
      mutationId: input.mutationId,
      internal: input.internal === true,
      now,
      tx,
      hasPendingEntityPurge: (entityType, entityId) =>
        tx.get(
          "SELECT 1 FROM ws_alarms WHERE owner = ?",
          entityPurgeAlarmOwner({ entityType, entityId }),
        ) !== undefined,
      getMember: (targetAccountId) => {
        const row = tx.get(
          "SELECT account_id, role, display_name FROM ws_roster WHERE account_id = ?",
          targetAccountId,
        );
        if (!row) return null;
        const parsed = rosterRowSchema.parse(row);
        return {
          accountId: parsed.account_id,
          role: parsed.role,
          name: parsed.display_name ?? null,
        };
      },
      nextCounter: (name) => nextCounterTx(tx, name),
      emitChange: (change) => {
        const record = emitChangeTx(tx, input.accountId, now, change);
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

    const result = handler(ctx, input.payload);
    const seq = readIntMeta(tx, "seq", 0);

    tx.run(
      `INSERT INTO ws_mutations (mutation_id, mutation_type, actor_account_id, seq, result_json, changes_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      input.mutationId,
      input.type,
      input.accountId,
      seq,
      JSON.stringify(result ?? null),
      JSON.stringify(emittedChanges),
      now,
    );

    // Prune expired change log & mutation idempotency entries and schedule next retention alarm.
    pruneExpiredRetentionTx(tx, now, runtime.changeLogRetentionMs, runtime.mutationRetentionMs);
    alarmTouched = true;

    return {
      output: {
        mutationId: input.mutationId,
        seq,
        result: result ?? null,
        changes: emittedChanges,
        deduplicated: false,
      },
      lifecycleEvents,
      alarmTouched,
    };
  });

  if (committed.alarmTouched) {
    await runtime.syncDurableAlarm();
  }

  if (!committed.output.deduplicated) {
    await runtime.dispatchEntityLifecycleEvents(committed.lifecycleEvents, now);
    if (committed.output.changes.length > 0) {
      runtime.onBroadcastChanges?.(committed.output.changes, input.excludeSocketId);
    }
  }

  return committed.output;
}
