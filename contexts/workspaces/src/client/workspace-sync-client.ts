import {
  definePartitionedSyncCollection,
  defineSyncCollection,
  openSyncSession,
  type SyncMutationRejection,
} from "@sigo/sync-client";
import { z } from "zod";

import { workspaceRoleSchema } from "../contract.ts";
import { WORKSPACE_SYNC_CONTRACT_VERSION } from "../contract/sync-contract-version.ts";
import { WORKSPACE_SYNC_ERROR_CODES } from "../sync-contract.ts";
import type {
  OpenWorkspaceSyncSessionOptions,
  WorkspaceSyncSession,
} from "./workspace-sync-client-types.ts";
import {
  deleteWorkspaceSyncReplica,
  supersededWorkspaceSyncDbNames,
  workspaceSyncDbName,
  workspaceSyncMetadataFields,
} from "./workspace-sync-idb.ts";
import {
  workspaceMutationRejectionSchema,
  workspacePermanentRejectionCodes,
  type WorkspaceMutationRejection,
} from "./workspace-sync-outbox.ts";
import { createWorkspaceSyncTransport } from "./workspace-sync-transport.ts";

export type {
  OpenWorkspaceSyncSessionOptions,
  WorkspaceSyncCollection,
  WorkspaceSyncCollectionDescriptor,
  WorkspaceSyncCollectionEntry,
  WorkspaceSyncConnectWebSocket,
  WorkspaceSyncOutboxPort,
  WorkspaceSyncPartition,
  WorkspaceSyncPartitionedCollectionDescriptor,
  WorkspaceSyncProgress,
  WorkspaceSyncSession,
  WorkspaceSyncStatus,
  WorkspaceSyncStoragePort,
  WorkspaceSyncStoredRows,
  WorkspaceSyncWebSocket,
} from "./workspace-sync-client-types.ts";
export {
  getInternalTanStackCollection,
  isSyncCollectionReady as isWorkspaceSyncCollectionReady,
  type InternalCollectionState,
  type SyncBroadcastChannel as WorkspaceSyncBroadcastChannel,
  type SyncBroadcastChannelFactory as WorkspaceSyncBroadcastChannelFactory,
} from "@sigo/sync-client";
export {
  WorkspaceSyncMutationRejectedError,
  type WorkspaceClientMutateInput,
  type WorkspaceMutationRejection,
  type WorkspaceOptimisticOp,
  type WorkspacePatchCondition,
} from "./workspace-sync-outbox.ts";
export type { WorkspaceSyncPersistedState } from "./workspace-sync-idb.ts";

export {
  definePartitionedSyncCollection as definePartitionedWorkspaceCollection,
  defineSyncCollection as defineWorkspaceCollection,
};

/** Tells people. Refusals that earlier versions stored have only this text, so it stays as it is. */
const OUTDATED_CHANGE_MESSAGE =
  "This change was made with an older version of Sigo and was not synced. Make it again if you still need it.";
const OUTDATED_CHANGE = "outdated_change";
const outdatedChangeSchema = z.object({ reason: z.literal(OUTDATED_CHANGE) });

export function openWorkspaceSyncSession(
  options: OpenWorkspaceSyncSessionOptions,
): WorkspaceSyncSession {
  const { workspaceId, serviceOrigin, accountId, storage, onAccessRevoked, onMutationRejected } =
    options;
  const transport = createWorkspaceSyncTransport(options);
  const session = openSyncSession({
    ...options,
    scope: { serviceOrigin, id: workspaceId, kind: "workspace", accountId: accountId ?? "" },
    contractVersion: WORKSPACE_SYNC_CONTRACT_VERSION,
    transport,
    replica: {
      dbName: options.dbName ?? workspaceSyncDbName(serviceOrigin, workspaceId, accountId),
      metadataFields: workspaceSyncMetadataFields,
      supersedes: options.dbName
        ? undefined
        : {
            dbNames: supersededWorkspaceSyncDbNames(serviceOrigin, workspaceId, accountId),
            accountId,
          },
    },
    storage: storage && {
      async loadInitialState() {
        const cached = await storage.loadInitialState();
        return cached && { ...cached, scopeKey: cached.workspaceKey };
      },
      saveSnapshot({ scopeKey, role, ...state }) {
        return storage.saveSnapshot({
          ...state,
          workspaceKey: scopeKey,
          role: normalizeRole(role),
        });
      },
      partitions: storage.partitions,
      saveDelta: (input) => storage.saveDelta(input),
      clear: () => storage.clear(),
    },
    outdatedMutation: {
      code: WORKSPACE_SYNC_ERROR_CODES.invalidMutation,
      reason: OUTDATED_CHANGE_MESSAGE,
      data: { reason: OUTDATED_CHANGE },
    },
    permanentRejectionCodes: workspacePermanentRejectionCodes,
    onMutationRejected: onMutationRejected && workspaceRejectionListener(onMutationRejected),
    onAccessRevoked(reason) {
      if (accountId && !options.dbName && !storage && options.indexedDB !== null) {
        const indexedDB = options.indexedDB ?? undefined;
        for (const dbName of supersededWorkspaceSyncDbNames(serviceOrigin, workspaceId, accountId))
          void deleteWorkspaceSyncReplica({ serviceOrigin, workspaceId, dbName, indexedDB }).catch(
            () => undefined,
          );
      }
      onAccessRevoked?.(reason);
    },
  });

  return {
    ...session,
    accountId,
    workspaceId,
    optimisticClearOutcomeReferences(outcome) {
      return options.collections.flatMap(
        (collection) => collection.onClearOutcomeReferences?.(session, outcome) ?? [],
      );
    },
    async listArchivedMutations() {
      return (await session.listArchivedMutations()).flatMap((rejection) => {
        const parsed = workspaceMutationRejectionSchema.safeParse(rejection);
        return parsed.success ? [parsed.data] : [];
      });
    },
    getRecoveryGeneration: () => transport.recovery?.generation ?? 1,
    getWorkspaceKey: () => session.getScopeKey(),
    getRole: () => normalizeRole(session.getRole()),
    onMutationRejected: (listener) =>
      session.onMutationRejected(workspaceRejectionListener(listener)),
  };
}

/** Another version of Sigo made this change, so it was never sent (ADR-0090). */
export function isOutdatedWorkspaceChange(rejection: WorkspaceMutationRejection): boolean {
  const { data, reason } = rejection;
  return data === undefined
    ? reason === OUTDATED_CHANGE_MESSAGE
    : outdatedChangeSchema.safeParse(data).success;
}

function normalizeRole(role: unknown) {
  const parsed = workspaceRoleSchema.safeParse(role);
  return parsed.success ? parsed.data : null;
}

function workspaceRejectionListener(
  listener: NonNullable<OpenWorkspaceSyncSessionOptions["onMutationRejected"]>,
): (rejection: SyncMutationRejection) => void {
  return (rejection) => {
    const parsed = workspaceMutationRejectionSchema.safeParse(rejection);
    if (parsed.success) listener(parsed.data);
  };
}
