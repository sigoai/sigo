// Shared client bindings for the Workspace API (ADR-0044). The `@sigo/workspaces/headless` entry point
// re-exports the oRPC client and query keys (api.ts), session Invite link secrets
// (invite-link-secrets.ts), and the React Query hooks grouped by area (hooks-workspace.ts,
// hooks-invitations.ts, hooks-access.ts).

export * from "./api.ts";
export * from "./invite-link-secrets.ts";
export * from "./hooks-workspace.ts";
export * from "./hooks-invitations.ts";
export * from "./hooks-access.ts";

export {
  classifyWorkspaceMutationRejection,
  createIndexedDbWorkspaceStorage,
  defineWorkspaceCollection,
  projectEventsCollectionDescriptor,
  projectOutcomesCollectionDescriptor,
  projectEvidenceCollectionDescriptor,
  projectsCollectionDescriptor,
  deleteWorkspaceSyncReplica,
  eraseWorkspaceSyncReplicas,
  supersededWorkspaceSyncDbNames,
  openWorkspaceSyncSession,
  WORKSPACE_CONTENT_SYNC_COLLECTIONS,
  WORKSPACE_SYNC_IDB_VERSION,
  workspaceMutationRejectionSchema,
  workspaceOptimisticOpSchema,
  workspacePatchConditionSchema,
  workspaceSyncDbName,
  WorkspaceSyncMutationRejectedError,
  type CreateIndexedDbWorkspaceStorageOptions,
  type DeleteWorkspaceSyncReplicaOptions,
  type OpenWorkspaceSyncSessionOptions,
  type WorkspaceClientMutateInput,
  type WorkspaceIndexedDbStore,
  type WorkspaceMutationRejection,
  type WorkspaceOptimisticOp,
  type WorkspacePatchCondition,
  type WorkspaceSyncBroadcastChannel,
  type WorkspaceSyncBroadcastChannelFactory,
  type WorkspaceSyncCollection,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncCollectionEntry,
  type WorkspaceSyncConnectWebSocket,
  type WorkspaceSyncIdbFactory,
  type WorkspaceSyncOutboxPort,
  type WorkspaceSyncOutboxStorageAdapter,
  type WorkspaceSyncPersistedState,
  type WorkspaceSyncProgress,
  type WorkspaceSyncSession,
  type WorkspaceSyncStatus,
  type WorkspaceSyncStoragePort,
  type WorkspaceSyncWebSocket,
} from "../client.ts";
export {
  useWorkspaceSyncCollection,
  useWorkspaceSyncState,
  type UseWorkspaceSyncCollectionResult,
  type WorkspaceSyncStateSnapshot,
} from "./use-workspace-sync.ts";

export { calculateProjectProgress, type ProjectProgress } from "../project-progress.ts";
