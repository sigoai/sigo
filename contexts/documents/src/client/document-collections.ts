import {
  DOCUMENT_COMMENT_ANCHORS_COLLECTION,
  documentCommentAnchorRowSchema,
  type DocumentCommentAnchorRow,
} from "@sigo/comments/contract";
import {
  definePartitionedWorkspaceCollection,
  type WorkspaceSyncPartitionedCollectionDescriptor,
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

export const documentAnchorsDescriptor: WorkspaceSyncPartitionedCollectionDescriptor<DocumentCommentAnchorRow> =
  definePartitionedWorkspaceCollection({
    name: DOCUMENT_COMMENT_ANCHORS_COLLECTION,
    schema: documentCommentAnchorRowSchema,
    getKey: (row) => row.id,
    partitionOf: (row) => row.documentId,
  });
/** Convenience list of all sync collections owned by `@sigo/documents` for `openWorkspaceSyncSession`. */
export const DOCUMENT_SYNC_COLLECTIONS: readonly WorkspaceSyncCollectionEntry[] = [
  documentsCollectionDescriptor,
  documentAnchorsDescriptor,
];
