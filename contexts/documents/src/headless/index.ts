import {
  useWorkspaceSyncCollection,
  type UseWorkspaceSyncCollectionResult,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/headless";

import { documentsCollectionDescriptor } from "../client.ts";
import type { WorkspaceDocumentListItem } from "../contract.ts";

export {
  DOCUMENT_SYNC_COLLECTIONS,
  createDocumentOptimistically,
  documentsCollectionDescriptor,
  setDocumentProjectOptimistically,
} from "../client.ts";

/** Live-updating list of Documents in `session`, backed by `@sigo/workspaces`'s sync client. */
export function useWorkspaceDocuments(
  session: WorkspaceSyncSession,
): UseWorkspaceSyncCollectionResult<WorkspaceDocumentListItem> {
  return useWorkspaceSyncCollection(session, documentsCollectionDescriptor);
}
