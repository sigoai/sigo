import {
  defineWorkspaceCollection,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncCollectionEntry,
} from "@sigo/workspaces/client";

import {
  DOCUMENTS_COLLECTION,
  workspaceDocumentListItemSchema,
  type WorkspaceDocumentListItem,
} from "../document-contract.ts";

// Document sync collections owned by `@sigo/documents` (ADR-0069).

export const documentsCollectionDescriptor: WorkspaceSyncCollectionDescriptor<WorkspaceDocumentListItem> =
  defineWorkspaceCollection({
    name: DOCUMENTS_COLLECTION,
    schema: workspaceDocumentListItemSchema,
    getKey: (document) => document.id,
  });

/** Convenience list of all sync collections owned by `@sigo/documents` for `openWorkspaceSyncSession`. */
export const DOCUMENT_SYNC_COLLECTIONS: readonly WorkspaceSyncCollectionEntry[] = [
  documentsCollectionDescriptor,
];
