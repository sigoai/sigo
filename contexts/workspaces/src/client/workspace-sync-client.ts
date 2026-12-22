import {
  defineSyncCollection,
  openSyncSession,
  type SyncMutationRejection,
} from "@sigo/sync-client";

import { workspaceRoleSchema } from "../contract.ts";
import {
  LEGACY_TASK_MOVE_MESSAGE,
  WORKSPACE_REPLICA_SCHEMA_VERSION,
  upgradeCachedWorkspacePatch,
  upgradeCachedWorkspaceRow,
  upgradeWorkspaceOutboxMutation,
} from "../contract/replica-upgrade.ts";
import { WORKSPACE_SYNC_CONTRACT_VERSION } from "../contract/sync-contract-version.ts";
import type {
  OpenWorkspaceSyncSessionOptions,
  WorkspaceSyncSession,
} from "./workspace-sync-client-types.ts";
import {
  deleteWorkspaceSyncReplica,
  workspaceSyncDbName,
  workspaceSyncMetadataFields,
} from "./workspace-sync-idb.ts";
import {
  workspaceMutationRejectionSchema,
  workspacePermanentRejectionCodes,
} from "./workspace-sync-outbox.ts";
import { createWorkspaceSyncTransport } from "./workspace-sync-transport.ts";

export type {
  OpenWorkspaceSyncSessionOptions,
  WorkspaceSyncCollection,
  WorkspaceSyncCollectionDescriptor,
  WorkspaceSyncCollectionEntry,
  WorkspaceSyncConnectWebSocket,
  WorkspaceSyncOutboxPort,
  WorkspaceSyncProgress,
  WorkspaceSyncSession,
  WorkspaceSyncStatus,
  WorkspaceSyncStoragePort,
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

export { defineSyncCollection as defineWorkspaceCollection };

export function openWorkspaceSyncSession(
  options: OpenWorkspaceSyncSessionOptions,
): WorkspaceSyncSession {
  const { workspaceId, serviceOrigin, accountId, storage, onAccessRevoked, onMutationRejected } =
    options;
  const legacyDb = workspaceSyncDbName(serviceOrigin, workspaceId);
  const session = openSyncSession({
    ...options,
    scope: { serviceOrigin, id: workspaceId, kind: "workspace", accountId: accountId ?? "" },
    contractVersion: WORKSPACE_SYNC_CONTRACT_VERSION,
    transport: createWorkspaceSyncTransport(options),
    replica: {
      dbName: options.dbName ?? (accountId ? undefined : legacyDb),
      metadataFields: workspaceSyncMetadataFields,
      legacy: accountId && !options.dbName ? { dbName: legacyDb, accountId } : undefined,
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
      saveDelta: (input) => storage.saveDelta(input),
      clear: () => storage.clear(),
    },
    upgradeReplica: {
      version: WORKSPACE_REPLICA_SCHEMA_VERSION,
      upgradeRow: upgradeCachedWorkspaceRow,
      upgradePatch: upgradeCachedWorkspacePatch,
      upgradeMutation: upgradeWorkspaceOutboxMutation,
      rejectedMutationReason: LEGACY_TASK_MOVE_MESSAGE,
    },
    permanentRejectionCodes: workspacePermanentRejectionCodes,
    onMutationRejected: onMutationRejected && workspaceRejectionListener(onMutationRejected),
    onAccessRevoked(reason) {
      if (accountId && !options.dbName && !storage && options.indexedDB !== null) {
        void deleteWorkspaceSyncReplica({
          serviceOrigin,
          workspaceId,
          indexedDB: options.indexedDB ?? undefined,
        }).catch(() => undefined);
      }
      onAccessRevoked?.(reason);
    },
  });

  return {
    ...session,
    workspaceId,
    async listArchivedMutations() {
      return (await session.listArchivedMutations()).flatMap((rejection) => {
        const parsed = workspaceMutationRejectionSchema.safeParse(rejection);
        return parsed.success ? [parsed.data] : [];
      });
    },
    getWorkspaceKey: () => session.getScopeKey(),
    getRole: () => normalizeRole(session.getRole()),
    onMutationRejected: (listener) =>
      session.onMutationRejected(workspaceRejectionListener(listener)),
  };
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
