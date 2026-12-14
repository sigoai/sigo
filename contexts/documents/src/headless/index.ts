import {
  useWorkspaceSyncCollection,
  type UseWorkspaceSyncCollectionResult,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/headless";

import { documentsCollectionDescriptor } from "../client.ts";
import type { WorkspaceDocumentListItem } from "../contract.ts";

export {
  DOCUMENT_SEARCH_INDEX_DB_NAME,
  DOCUMENT_SEARCH_INDEX_STORE_NAME,
  DOCUMENT_SYNC_COLLECTIONS,
  DocumentSearchError,
  clearAllDocumentSearchIndexes,
  clearWorkspaceDocumentSearchIndex,
  createDocumentOptimistically,
  createIndexedDbDocumentSearchPersistence,
  createWorkspaceDocumentSearchIndex,
  documentsCollectionDescriptor,
  listDocumentBacklinks,
  searchWorkspaceDocuments,
  setDocumentProjectOptimistically,
  type CreateWorkspaceDocumentSearchIndexOptions,
  type DocumentSearchIndexPersistencePort,
  type PersistedDocumentSearchIndex,
  type SearchWorkspaceDocumentsOptions,
  type WorkspaceDocumentSearchIndex,
} from "../client.ts";

/** Live-updating list of Documents in `session`, backed by `@sigo/workspaces`'s sync client. */
export function useWorkspaceDocuments(
  session: WorkspaceSyncSession,
): UseWorkspaceSyncCollectionResult<WorkspaceDocumentListItem> {
  return useWorkspaceSyncCollection(session, documentsCollectionDescriptor);
}
