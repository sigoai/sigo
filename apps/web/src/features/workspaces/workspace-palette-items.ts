import type { ItemRef, PaletteItem } from "@sigo/commands";
import { documentsCollectionDescriptor } from "@sigo/documents/client";
import {
  documentLinkReference,
  documentPaletteItems,
  type WorkspaceDocumentListItem,
} from "@sigo/documents/contract";
import { taskViewsCollectionDescriptor } from "@sigo/tasks/client";
import { canMutateTasks, taskViewPaletteItems, type TaskViewRow } from "@sigo/tasks/contract";
import { projectsCollectionDescriptor } from "@sigo/workspaces/client";
import {
  projectLinkReference,
  projectPaletteItems,
  workspacePaletteItems,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";

import { useActiveWorkspaceTasksBridge, useCollectionRows } from "../tasks/index.ts";
import { useCachedWorkspaceList } from "./workspaces-api.ts";

// Command palette Workspace, View, Project, and Document items (ADR-0065, SIGO-739). Workspaces come from the cached
// Workspace list; Projects and Document titles from the open Workspace's local replica. Nothing here fetches, and
// another Workspace's Projects and Documents are not listed until it is opened.

const EMPTY_PROJECTS: readonly WorkspaceProject[] = [];
const EMPTY_VIEWS: readonly TaskViewRow[] = [];
const EMPTY_DOCUMENTS: readonly WorkspaceDocumentListItem[] = [];

export interface WorkspacePaletteSource {
  readonly items: readonly PaletteItem[];
  /** Reference in the canonical link of a listed Project or Document. */
  readonly linkReference: (ref: ItemRef) => string | undefined;
}

export function useWorkspacePaletteItems(): readonly PaletteItem[] {
  return useWorkspacePaletteSource().items;
}

export function useWorkspacePaletteSource(): WorkspacePaletteSource {
  const workspaces = useCachedWorkspaceList();
  const bridge = useActiveWorkspaceTasksBridge();
  const session = bridge?.session ?? null;
  const projects = useCollectionRows(
    session,
    (open) => open.getCollection(projectsCollectionDescriptor),
    EMPTY_PROJECTS,
  );
  const documents = useCollectionRows(
    session,
    (open) => open.getCollection(documentsCollectionDescriptor),
    EMPTY_DOCUMENTS,
  );
  const views = useCollectionRows(
    session,
    (open) => open.getCollection(taskViewsCollectionDescriptor),
    EMPTY_VIEWS,
  );
  const listed = workspacePaletteItems(workspaces ?? []);
  const linkReference = (ref: ItemRef) => {
    if (ref.kind === "project") {
      const project = projects.find(({ id }) => id === ref.projectId);
      return project && projectLinkReference(project);
    }
    if (ref.kind !== "document") return undefined;
    const document = documents.find(({ id }) => id === ref.documentId);
    return document && documentLinkReference(document);
  };
  if (!bridge) return { items: listed, linkReference };
  const snapshot = { workspaceId: bridge.workspace.id, workspaceName: bridge.workspace.name };
  return {
    items: [
      ...listed,
      ...taskViewPaletteItems({
        ...snapshot,
        views,
        canOwnTasks: canMutateTasks(bridge.workspace.role),
      }),
      ...projectPaletteItems({ ...snapshot, projects }),
      ...documentPaletteItems({ ...snapshot, documents }),
    ],
    linkReference,
  };
}
