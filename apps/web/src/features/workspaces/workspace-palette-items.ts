import type { PaletteItem } from "@sigo/commands";
import { documentsCollectionDescriptor } from "@sigo/documents/client";
import { documentPaletteItems, type WorkspaceDocumentListItem } from "@sigo/documents/contract";
import { projectsCollectionDescriptor } from "@sigo/workspaces/client";
import {
  projectPaletteItems,
  workspacePaletteItems,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";

import { useActiveWorkspaceTasksBridge, useCollectionRows } from "../tasks/index.ts";
import { useCachedWorkspaceList } from "./workspaces-api.ts";

// Command palette Workspace, Project, and Document items (ADR-0065, SIGO-739). Workspaces come from the cached
// Workspace list; Projects and Document titles from the open Workspace's local replica. Nothing here fetches, and
// another Workspace's Projects and Documents are not listed until it is opened.

const EMPTY_PROJECTS: readonly WorkspaceProject[] = [];
const EMPTY_DOCUMENTS: readonly WorkspaceDocumentListItem[] = [];

export function useWorkspacePaletteItems(): readonly PaletteItem[] {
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
  const listed = workspacePaletteItems(workspaces ?? []);
  if (!bridge) return listed;
  const snapshot = { workspaceId: bridge.workspace.id, workspaceName: bridge.workspace.name };
  return [
    ...listed,
    ...projectPaletteItems({ ...snapshot, projects }),
    ...documentPaletteItems({ ...snapshot, documents }),
  ];
}
