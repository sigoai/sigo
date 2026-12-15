import {
  deleteWorkspaceSyncReplica,
  workspaceSyncDbName,
  WORKSPACE_SYNC_IDB_PREFIX,
} from "@sigo/workspaces/client";

import { takeSyncedWorkspaceIds } from "./task-draft-storage.ts";

/** Removes the old Service-scoped replicas before sign-in or as part of Service sign-out. */
export async function eraseLegacyWorkspaceReplicas(serviceOrigin: string): Promise<void> {
  const dbNames = new Set(
    takeSyncedWorkspaceIds(serviceOrigin).map((id) => workspaceSyncDbName(serviceOrigin, id)),
  );
  const prefix = `${WORKSPACE_SYNC_IDB_PREFIX}${encodeURIComponent(serviceOrigin)}:`;
  if (typeof indexedDB !== "undefined" && typeof indexedDB.databases === "function") {
    try {
      for (const { name } of await indexedDB.databases()) {
        if (name?.startsWith(prefix)) dbNames.add(name);
      }
    } catch {
      // Fall back to the registry when IndexedDB enumeration is unavailable.
    }
  }
  await Promise.all(
    [...dbNames].map((dbName) =>
      deleteWorkspaceSyncReplica({ serviceOrigin, workspaceId: "", dbName }),
    ),
  );
}
