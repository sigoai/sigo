import {
  createIndexedDbSyncStorage,
  deleteSyncReplica,
  eraseReplicaDatabases,
  SYNC_IDB_VERSION,
  syncDbName,
  type SyncIdbFactory,
  type SyncIndexedDbStore,
  type SyncPersistedState,
} from "@sigo/sync-client";

import { workspaceRoleSchema, type WorkspaceRole } from "../contract.ts";
import { WORKSPACE_SYNC_CONTRACT_VERSION } from "../contract/sync-contract-version.ts";

export {
  type SyncIdbFactory as WorkspaceSyncIdbFactory,
  type SyncOutboxStorageAdapter as WorkspaceSyncOutboxStorageAdapter,
} from "@sigo/sync-client";
export { SYNC_IDB_VERSION as WORKSPACE_SYNC_IDB_VERSION };
export const workspaceSyncMetadataFields: { readonly id: string; readonly key: string } = {
  id: "workspaceId",
  key: "workspaceKey",
};

const DB_NAME = /^sigo-workspace-sync:v\d+:([^:]+):(?:([^:]+):)?([^:]+)$/;

function versionedDbName(version: number, parts: readonly string[]): string {
  return [`sigo-workspace-sync:v${String(version)}`, ...parts.map(encodeURIComponent)].join(":");
}

/**
 * The replica of one Workspace for one Account. The contract version is part of the name, so another
 * version never reads these rows (ADR-0090).
 */
export function workspaceSyncDbName(
  serviceOrigin: string,
  workspaceId: string,
  accountId?: string,
): string {
  const parts = [serviceOrigin, ...(accountId ? [accountId] : []), workspaceId];
  return versionedDbName(WORKSPACE_SYNC_CONTRACT_VERSION, parts);
}

/** Names that older clients used for the same replica. */
export function supersededWorkspaceSyncDbNames(
  serviceOrigin: string,
  workspaceId: string,
  accountId?: string,
): string[] {
  const names: string[] = [];
  for (let version = WORKSPACE_SYNC_CONTRACT_VERSION - 1; version >= 1; version -= 1) {
    if (accountId) names.push(versionedDbName(version, [serviceOrigin, accountId, workspaceId]));
    else names.push(versionedDbName(version, [serviceOrigin, workspaceId]));
  }
  // Account replicas used the shared sync name before the version became part of it.
  if (accountId)
    names.push(syncDbName({ serviceOrigin, accountId, kind: "workspace", id: workspaceId }));
  return names;
}

/** Deletes the Workspace replicas of a Service on this device, whatever contract version wrote them. */
export async function eraseWorkspaceSyncReplicas(
  serviceOrigin: string,
  filter: {
    readonly workspaceId?: string | undefined;
    /** Only replicas from before they belonged to one Account. */
    readonly unowned?: boolean | undefined;
  } = {},
): Promise<void> {
  const service = encodeURIComponent(serviceOrigin);
  const workspace = filter.workspaceId && encodeURIComponent(filter.workspaceId);
  await eraseReplicaDatabases((dbName) => {
    const [, origin, account, id] = DB_NAME.exec(dbName) ?? [];
    return (
      origin === service &&
      (workspace === undefined || id === workspace) &&
      (!filter.unowned || account === undefined)
    );
  });
}

interface WorkspaceReplicaLocation {
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly accountId?: string | undefined;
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
  const dbName =
    options.dbName ??
    workspaceSyncDbName(options.serviceOrigin, options.workspaceId, options.accountId);
  const store = createIndexedDbSyncStorage({
    ...options,
    scopeId: options.workspaceId,
    dbName,
    metadataFields: workspaceSyncMetadataFields,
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
    dbName:
      options.dbName ??
      workspaceSyncDbName(options.serviceOrigin, options.workspaceId, options.accountId),
  });
}
