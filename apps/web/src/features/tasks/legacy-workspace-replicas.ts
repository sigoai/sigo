import {
  deleteWorkspaceSyncReplica,
  eraseWorkspaceSyncReplicas,
  supersededWorkspaceSyncDbNames,
} from "@sigo/workspaces/client";

import { takeSyncedWorkspaceIds } from "./task-draft-storage.ts";

/**
 * Removes the Service-scoped replicas from before a replica belonged to one Account, before sign-in or
 * as part of Service sign-out.
 */
export async function eraseLegacyWorkspaceReplicas(serviceOrigin: string): Promise<void> {
  // The oldest replicas were never registered, so engines without IndexedDB enumeration need the ids.
  const unregistered = takeSyncedWorkspaceIds(serviceOrigin).flatMap((workspaceId) =>
    supersededWorkspaceSyncDbNames(serviceOrigin, workspaceId).map((dbName) =>
      deleteWorkspaceSyncReplica({ serviceOrigin, workspaceId, dbName }),
    ),
  );
  await Promise.all([
    ...unregistered,
    eraseWorkspaceSyncReplicas(serviceOrigin, { unowned: true }),
  ]);
}
