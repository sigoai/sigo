export { SyncUpgradeRequiredError } from "@sigo/sync-client";
export { createWorkspaceHttpClient } from "./client/workspace-http-client.ts";
export {
  definePartitionedWorkspaceCollection,
  defineWorkspaceCollection,
  openWorkspaceSyncSession,
  isOutdatedWorkspaceChange,
  isWorkspaceSyncCollectionReady,
  WorkspaceSyncMutationRejectedError,
  type OpenWorkspaceSyncSessionOptions,
  type WorkspaceClientMutateInput,
  type WorkspaceMutationRejection,
  type WorkspaceOptimisticOp,
  type WorkspacePatchCondition,
  type WorkspaceSyncBroadcastChannel,
  type WorkspaceSyncBroadcastChannelFactory,
  type WorkspaceSyncCollection,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncCollectionEntry,
  type WorkspaceSyncConnectWebSocket,
  type WorkspaceSyncOutboxPort,
  type WorkspaceSyncPartition,
  type WorkspaceSyncPartitionedCollectionDescriptor,
  type WorkspaceSyncPersistedState,
  type WorkspaceSyncProgress,
  type WorkspaceSyncSession,
  type WorkspaceSyncStatus,
  type WorkspaceSyncStoragePort,
  type WorkspaceSyncStoredRows,
  type WorkspaceSyncWebSocket,
} from "./client/workspace-sync-client.ts";
export {
  createIndexedDbWorkspaceStorage,
  deleteWorkspaceSyncReplica,
  eraseWorkspaceSyncReplicas,
  supersededWorkspaceSyncDbNames,
  WORKSPACE_SYNC_IDB_VERSION,
  workspaceSyncDbName,
  type CreateIndexedDbWorkspaceStorageOptions,
  type DeleteWorkspaceSyncReplicaOptions,
  type WorkspaceIndexedDbStore,
  type WorkspaceSyncIdbFactory,
  type WorkspaceSyncOutboxStorageAdapter,
} from "./client/workspace-sync-idb.ts";
export {
  classifyWorkspaceMutationRejection,
  workspaceMutationRejectionSchema,
  workspaceOptimisticOpSchema,
  workspacePatchConditionSchema,
} from "./client/workspace-sync-outbox.ts";

export {
  WORKSPACE_CONTENT_SYNC_COLLECTIONS,
  projectEventsCollectionDescriptor,
  projectOutcomesCollectionDescriptor,
  projectEvidenceCollectionDescriptor,
  projectDecisionsCollectionDescriptor,
  projectPinsCollectionDescriptor,
  projectsCollectionDescriptor,
} from "./client/workspace-content-collections.ts";

export {
  createProjectOptimistically,
  optimisticProjectAutoStart,
  deleteProjectOptimistically,
  restoreProjectOptimistically,
  resolveProjectByWorkspaceKey,
  updateProjectOptimistically,
} from "./client/project-client.ts";
export { setProjectPinned, fetchPinnedProjects } from "./client/project-pin-client.ts";
export { mutateDecisionOptimistically } from "./client/project-decision-client.ts";
export { mutateOutcomeOptimistically } from "./client/project-outcome-client.ts";
