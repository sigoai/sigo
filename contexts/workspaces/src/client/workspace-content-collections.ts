import {
  DOCUMENTS_COLLECTION,
  workspaceDocumentSchema,
  type WorkspaceDocument,
} from "../document-contract.ts";
import {
  PROJECTS_COLLECTION,
  PROJECT_EVENTS_COLLECTION,
  projectEventSchema,
  workspaceProjectSchema,
  type ProjectEvent,
  type WorkspaceProject,
} from "../project-contract.ts";
import {
  defineWorkspaceCollection,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncCollectionEntry,
} from "./workspace-sync-client.ts";

export const projectsCollectionDescriptor: WorkspaceSyncCollectionDescriptor<WorkspaceProject> =
  defineWorkspaceCollection({
    name: PROJECTS_COLLECTION,
    schema: workspaceProjectSchema,
    getKey: (project) => project.id,
  });

export const projectEventsCollectionDescriptor: WorkspaceSyncCollectionDescriptor<ProjectEvent> =
  defineWorkspaceCollection({
    name: PROJECT_EVENTS_COLLECTION,
    schema: projectEventSchema,
    getKey: (event) => event.id,
  });

export const documentsCollectionDescriptor: WorkspaceSyncCollectionDescriptor<WorkspaceDocument> =
  defineWorkspaceCollection({
    name: DOCUMENTS_COLLECTION,
    schema: workspaceDocumentSchema,
    getKey: (document) => document.id,
  });

export const WORKSPACE_CONTENT_SYNC_COLLECTIONS: readonly WorkspaceSyncCollectionEntry[] = [
  projectsCollectionDescriptor,
  projectEventsCollectionDescriptor,
  documentsCollectionDescriptor,
];
