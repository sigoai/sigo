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
  type WorkspaceStoreKernelRuntime,
} from "./workspace-store-kernel-types.ts";

export function executeWorkspaceMutation(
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
  const lifecycleEvents: WorkspaceEntityLifecycleEvent[] = [];
  const mutation = runtime.mutations.get(input.type);
  return runtime.sync.mutate({
    actorAccountId: input.accountId,
    mutationId: input.mutationId,
    type: input.type,
    excludeSocketId: input.excludeSocketId,
    authorize: (tx) => {
      const access = readWorkspaceAccess(tx, input.accountId);
      if (access.role === "guest" && mutation?.minimumRole !== "guest") {
        throw new WorkspaceStoreError(
          "GUEST_READ_ONLY",
          "Guests can only view and comment in this Workspace.",
        );
      }
      if (!input.internal && input.mutationId.startsWith("room:")) {
        throw new WorkspaceStoreError(
          "INVALID_MUTATION",
          "This mutation ID is reserved for rooms.",
        );
      }
      return access;
    },
    apply: (context, access) => {
      const { tx, now } = context;
      if (!mutation) {
        throw new WorkspaceStoreError("INVALID_MUTATION", `Unknown mutation type: ${input.type}`);
      }
      return mutation.handler(
        {
          ...context,
          workspaceId: access.workspaceId,
          workspaceKey: access.workspaceKey,
          actorAccountId: input.accountId,
          actorRole: access.role,
          actorName: access.actorName,
          internal: input.internal === true,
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
        },
        input.payload,
      );
    },
    afterCommit: (now) => runtime.dispatchEntityLifecycleEvents(lifecycleEvents, now),
  });
}
