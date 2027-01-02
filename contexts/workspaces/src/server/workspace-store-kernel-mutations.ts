import type { SqliteExecutor } from "@sigo/sqlite-store";

import { WORKSPACE_SYNC_CONTRACT_VERSION } from "../contract/sync-contract-version.ts";
import type { WorkspaceMutateOutput } from "../sync-contract.ts";
import { readWorkspaceAccess } from "./workspace-store-kernel-reads.ts";
import {
  entityPurgeAlarmOwner,
  ENTITY_PURGE_RETRY_MS,
  nextCounterTx,
  rosterRowSchema,
} from "./workspace-store-kernel-sql.ts";
import {
  WorkspaceStoreError,
  type WorkspaceEntityLifecycleEvent,
  type WorkspaceMutationContext,
  type WorkspaceStoreKernelRuntime,
} from "./workspace-store-kernel-types.ts";

export async function executeWorkspaceMutation(
  runtime: WorkspaceStoreKernelRuntime,
  input: {
    readonly accountId: string;
    readonly mutationId: string;
    readonly type: string;
    readonly payload: unknown;
    readonly internal?: boolean;
    readonly contractVersion?: number;
    readonly excludeSocketId?: string | undefined;
  },
): Promise<WorkspaceMutateOutput> {
  const lifecycleEvents: WorkspaceEntityLifecycleEvent[] = [];
  const mutation = runtime.mutations.get(input.type);
  const authorize = (tx: SqliteExecutor) => {
    const access = readWorkspaceAccess(tx, input.accountId);
    if (access.role === "guest" && mutation?.minimumRole !== "guest") {
      throw new WorkspaceStoreError(
        "GUEST_READ_ONLY",
        "Guests can only view and comment in this Workspace.",
      );
    }
    if (!input.internal && input.mutationId.startsWith("room:")) {
      throw new WorkspaceStoreError("INVALID_MUTATION", "This mutation ID is reserved for rooms.");
    }
    return access;
  };
  const prepare = runtime.modules.find((module) => module.mutations?.[input.type])
    ?.prepareMutations?.[input.type];
  let payload = input.payload;
  if (prepare) {
    runtime.ensureMigrated();
    authorize(runtime.store);
    payload = await prepare(input.accountId, payload);
  }
  return runtime.sync.mutate({
    actorAccountId: input.accountId,
    mutationId: input.mutationId,
    type: input.type,
    excludeSocketId: input.excludeSocketId,
    authorize,
    apply: (context, access) => {
      const { tx, now } = context;
      if (!mutation) {
        throw new WorkspaceStoreError("INVALID_MUTATION", `Unknown mutation type: ${input.type}`);
      }
      const ctx: WorkspaceMutationContext = {
        ...context,
        workspaceId: access.workspaceId,
        workspaceKey: access.workspaceKey,
        actorAccountId: input.accountId,
        actorRole: access.role,
        actorName: access.actorName,
        internal: input.internal === true,
        contractVersion: input.contractVersion ?? WORKSPACE_SYNC_CONTRACT_VERSION,
        mutationId: input.mutationId,
        hasPendingEntityPurge: (entityType, entityId) =>
          runtime.sync.hasAlarm(entityPurgeAlarmOwner({ entityType, entityId }), tx),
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
        clearOutcomeReferences: (id) => {
          for (const mod of runtime.modules) mod.onClearOutcomeReferences?.(ctx, id);
        },
        syncTextReferences: (text) => {
          const { workspaceId } = access;
          for (const mod of runtime.modules)
            mod.onSyncTextReferences?.({ tx, workspaceId, now }, text);
        },
        emitLifecycleEvent: (event) => {
          lifecycleEvents.push(event);
          if (event.kind === "entity_purged") {
            context.scheduleAlarm(entityPurgeAlarmOwner(event), now + ENTITY_PURGE_RETRY_MS);
          }
        },
      };
      return mutation.handler(ctx, payload);
    },
    afterCommit: (now) => runtime.dispatchEntityLifecycleEvents(lifecycleEvents, now),
  });
}
