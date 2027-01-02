import { queryKeys } from "@sigo/state/react";
import {
  fetchPinnedProjects,
  projectPinsCollectionDescriptor,
  projectsCollectionDescriptor,
  isWorkspaceSyncCollectionReady,
} from "@sigo/workspaces/client";
import {
  projectLinkReference,
  type ProjectPin,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { useEffect } from "react";

import type { SplitSidebarSection } from "../../ui/index.ts";
import { useAccountTransport } from "../account/account-transport.ts";
import { useActiveWorkspaceTasksBridge, useCollectionRows } from "../tasks/index.ts";
import { ProjectIcon } from "./projects/project-visuals.tsx";
import { projectLink } from "./workspaces-links.ts";

const emptyPins: readonly ProjectPin[] = [];
const emptyProjects: readonly WorkspaceProject[] = [];

export function useProjectSection(
  accountId: string,
  rowClass: string,
): SplitSidebarSection | undefined {
  const transport = useAccountTransport();
  const bridge = useActiveWorkspaceTasksBridge();
  const session = bridge?.session.accountId === accountId ? bridge.session : null;
  const projects = useCollectionRows(
    session,
    (open) => open.getCollection(projectsCollectionDescriptor),
    emptyProjects,
  );
  const pins = useCollectionRows(
    session,
    (open) => open.getCollection(projectPinsCollectionDescriptor),
    emptyPins,
  );
  const activeId = session?.workspaceId;
  const origin = transport?.origin;
  const { data, refetch } = useQuery({
    queryKey: queryKeys.service(origin ?? "", "workspaces", "pinned-projects", accountId),
    queryFn: ({ signal }) => (transport ? fetchPinnedProjects(transport, signal) : []),
    enabled: Boolean(transport),
    refetchInterval: 30_000,
    refetchOnWindowFocus: "always",
  });
  // Keep the account list current when switching Workspaces or returning home.
  useEffect(() => {
    if (origin) void refetch();
  }, [activeId, origin, refetch]);
  const search = useSearch({ strict: false });
  if (!transport) return;
  const groups = data ?? [];
  const ready =
    session &&
    isWorkspaceSyncCollectionReady(session.getCollection(projectPinsCollectionDescriptor));
  const visible = groups.filter(({ workspaceId }) => !ready || workspaceId !== activeId);
  if (ready && bridge) {
    const ids = new Set(pins.map(({ projectId }) => projectId));
    const pinned = projects.filter(({ id, deletedAt }) => ids.has(id) && deletedAt === null);
    if (pinned.length)
      visible.push({
        workspaceId: bridge.workspace.id,
        workspaceName: bridge.workspace.name,
        projects: pinned,
      });
  }
  if (!visible.length) return;
  return {
    slot: "sidebar-projects",
    title: "Projects",
    content: visible.flatMap(({ workspaceId, workspaceName, projects: rows }) =>
      rows.map((project) => (
        <Link
          key={workspaceId + ":" + project.id}
          {...projectLink(workspaceId, project)}
          title={project.name}
          aria-current={
            search.workspaces === workspaceId && search.project === projectLinkReference(project)
              ? "page"
              : undefined
          }
          className={rowClass}
        >
          <ProjectIcon icon={project.icon} color={project.color} className="size-4" />
          <span className="min-w-0 flex-1 truncate text-fg">{project.name}</span>
          {visible.length > 1 && (
            <span className="max-w-21 flex-none truncate text-label text-fg-subtle">
              {workspaceName}
            </span>
          )}
        </Link>
      )),
    ),
  };
}
