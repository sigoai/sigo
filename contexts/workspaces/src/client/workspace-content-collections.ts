import {
  DOCUMENTS_COLLECTION,
  workspaceDocumentListItemSchema,
  type WorkspaceDocumentListItem,
} from "../document-contract.ts";
import {
  PROJECTS_COLLECTION,
  workspaceProjectSchema,
  type WorkspaceProject,
} from "../project-contract.ts";
import {
  defineWorkspaceCollection,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncCollectionEntry,
} from "./workspace-sync-client.ts";

// Workspace content the local replica keeps for navigation (SIGO-739): Projects and Document titles. Document rows are
// parsed as list items, so their bodies never stay in the replica's memory.

export const workspaceProjectsCollectionDescriptor: WorkspaceSyncCollectionDescriptor<WorkspaceProject> =
  defineWorkspaceCollection({
    name: PROJECTS_COLLECTION,
    schema: workspaceProjectSchema,
    getKey: (project) => project.id,
  });

export const workspaceDocumentsCollectionDescriptor: WorkspaceSyncCollectionDescriptor<WorkspaceDocumentListItem> =
  defineWorkspaceCollection({
    name: DOCUMENTS_COLLECTION,
    schema: workspaceDocumentListItemSchema,
    getKey: (document) => document.id,
  });

/** Sync collections owned by `@sigo/workspaces` for `openWorkspaceSyncSession`. */
export const WORKSPACE_CONTENT_SYNC_COLLECTIONS: readonly WorkspaceSyncCollectionEntry[] = [
  workspaceProjectsCollectionDescriptor,
  workspaceDocumentsCollectionDescriptor,
];
