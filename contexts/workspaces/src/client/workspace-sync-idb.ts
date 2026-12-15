import {
  createIndexedDbSyncStorage,
  deleteSyncReplica,
  SYNC_IDB_VERSION,
  type SyncIdbFactory,
  type SyncIndexedDbStore,
  type SyncPersistedState,
} from "@sigo/sync-client";

import { workspaceRoleSchema, type WorkspaceRole } from "../contract.ts";
import { WORKSPACE_REPLICA_SCHEMA_VERSION } from "../contract/replica-upgrade.ts";

export {
  type SyncIdbFactory as WorkspaceSyncIdbFactory,
  type SyncOutboxStorageAdapter as WorkspaceSyncOutboxStorageAdapter,
} from "@sigo/sync-client";
export { SYNC_IDB_VERSION as WORKSPACE_SYNC_IDB_VERSION };
export const WORKSPACE_SYNC_IDB_PREFIX = "sigo-workspace-sync:v1:";

export const workspaceSyncMetadataFields: { readonly id: string; readonly key: string } = {
  id: "workspaceId",
  key: "workspaceKey",
};

export function workspaceSyncDbName(serviceOrigin: string, workspaceId: string): string {
  return `${WORKSPACE_SYNC_IDB_PREFIX}${encodeURIComponent(serviceOrigin)}:${encodeURIComponent(workspaceId)}`;
}

interface WorkspaceReplicaLocation {
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly dbName?: string | undefined;
  readonly indexedDB?: SyncIdbFactory | undefined;
}

export type DeleteWorkspaceSyncReplicaOptions = WorkspaceReplicaLocation;

export interface CreateIndexedDbWorkspaceStorageOptions extends WorkspaceReplicaLocation {
  readonly now?: (() => number) | undefined;
}

export interface WorkspaceSyncPersistedState extends Omit<SyncPersistedState, "scopeKey" | "role"> {
  readonly workspaceKey: string;
  readonly role?: WorkspaceRole | null | undefined;
}

type WorkspaceReplicaMetadata = Pick<WorkspaceSyncPersistedState, "workspaceKey" | "role">;
type WorkspaceSnapshot = Omit<WorkspaceSyncPersistedState, "snapshotCollections">;

export interface WorkspaceIndexedDbStore extends Omit<
  SyncIndexedDbStore,
  "loadInitialState" | "saveSnapshot" | "saveMetadata"
> {
  loadInitialState(): Promise<WorkspaceSyncPersistedState | null>;
  saveSnapshot(input: WorkspaceSnapshot): Promise<void>;
  saveMetadata(input: WorkspaceReplicaMetadata): Promise<void>;
}

export function createIndexedDbWorkspaceStorage(
  options: CreateIndexedDbWorkspaceStorageOptions,
): WorkspaceIndexedDbStore {
  const dbName = options.dbName ?? workspaceSyncDbName(options.serviceOrigin, options.workspaceId);
  const store = createIndexedDbSyncStorage({
    ...options,
    scopeId: options.workspaceId,
    dbName,
    metadataFields: workspaceSyncMetadataFields,
    version: WORKSPACE_REPLICA_SCHEMA_VERSION,
  });
  return {
    ...store,
    async loadInitialState() {
      const cached = await store.loadInitialState();
      if (!cached) return null;
      const { scopeKey, role, ...rest } = cached;
      const parsed = workspaceRoleSchema.nullable().optional().safeParse(role);
      return parsed.success ? { ...rest, workspaceKey: scopeKey, role: parsed.data } : null;
    },
    saveSnapshot({ workspaceKey, ...state }) {
      return store.saveSnapshot({ ...state, scopeKey: workspaceKey });
    },
    saveMetadata({ workspaceKey, role }) {
      return store.saveMetadata({ scopeKey: workspaceKey, role });
    },
  };
}

export async function deleteWorkspaceSyncReplica(
  options: DeleteWorkspaceSyncReplicaOptions,
): Promise<void> {
  await deleteSyncReplica({
    indexedDB: options.indexedDB,
    dbName: options.dbName ?? workspaceSyncDbName(options.serviceOrigin, options.workspaceId),
  });
}
