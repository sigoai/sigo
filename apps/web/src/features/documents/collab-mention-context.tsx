import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import { useNavigate } from "@tanstack/react-router";
import { createContext, use, type ReactNode } from "react";

import { explainerLink } from "../explainers/explainer-links.ts";
import {
  documentLink,
  projectLink,
  taskLink,
  workspaceSettingsLink,
  workspaceExplainersLink,
} from "../workspaces/workspaces-links.ts";

// Navigation bridge for inline mention chips and Backlinks across Documents, Task descriptions inside the active Workspace (ADR-0069, SIGO-799).

export interface CollabMentionNavigation {
  readonly openMember: (accountId: string) => void;
  readonly openTask: (taskKey: string) => void;
  readonly openDocument: (document: Pick<WorkspaceDocumentListItem, "shortId" | "title">) => void;
  readonly openExplainer?: (id: string, entryId: string | null) => void;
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
  address,
  children,
}: {
  readonly address: string | undefined;
  readonly children: ReactNode;
}) {
  const navigate = useNavigate();
  const navigation: CollabMentionNavigation | null = address
    ? {
        openExplainer: (id, entryId) =>
          void navigate(entryId ? workspaceExplainersLink(address, entryId) : explainerLink(id)),
        openMember: () => void navigate(workspaceSettingsLink("members")),
        openTask: (taskKey) => void navigate(taskLink(address, taskKey)),
        openDocument: (doc) => void navigate(documentLink(address, doc)),
        openProject: (project) => void navigate(projectLink(address, project)),
      }
    : null;
  return (
    <CollabMentionNavigationContext value={navigation}>{children}</CollabMentionNavigationContext>
  );
}

export function useOptionalCollabMentionNavigation(): CollabMentionNavigation | null {
  return use(CollabMentionNavigationContext);
}
