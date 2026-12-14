import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import { useNavigate } from "@tanstack/react-router";
import { createContext, use, type ReactNode } from "react";

import {
  documentLink,
  projectLink,
  taskLink,
  workspaceMembersLink,
} from "../workspaces/workspaces-links.ts";

// Navigation bridge for inline mention chips and Backlinks across Documents, Task descriptions,
// and Project briefs inside the active Workspace (ADR-0069, SIGO-799).

export interface CollabMentionNavigation {
  readonly openMember: (accountId: string) => void;
  readonly openTask: (taskKey: string) => void;
  readonly openDocument: (document: Pick<WorkspaceDocumentListItem, "shortId" | "title">) => void;
  readonly openProject: (project: Pick<WorkspaceProject, "shortId" | "name">) => void;
}

const CollabMentionNavigationContext = createContext<CollabMentionNavigation | null>(null);

export function CollabMentionNavigationProvider({
  navigation,
  children,
}: {
  readonly navigation: CollabMentionNavigation | null;
  readonly children: ReactNode;
}) {
  return (
    <CollabMentionNavigationContext value={navigation}>{children}</CollabMentionNavigationContext>
  );
}

/** Provides router-backed mention navigation for the active Workspace. */
export function WorkspaceMentionNavigationProvider({
  workspaceId,
  children,
}: {
  readonly workspaceId: string | undefined;
  readonly children: ReactNode;
}) {
  const navigate = useNavigate();
  const navigation: CollabMentionNavigation | null = workspaceId
    ? {
        openMember: () => void navigate(workspaceMembersLink(workspaceId)),
        openTask: (taskKey) => void navigate(taskLink(workspaceId, taskKey)),
        openDocument: (doc) => void navigate(documentLink(workspaceId, doc)),
        openProject: (project) => void navigate(projectLink(workspaceId, project)),
      }
    : null;
  return (
    <CollabMentionNavigationContext value={navigation}>{children}</CollabMentionNavigationContext>
  );
}

export function useOptionalCollabMentionNavigation(): CollabMentionNavigation | null {
  return use(CollabMentionNavigationContext);
}
