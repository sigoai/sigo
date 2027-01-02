import { queryKeys } from "@sigo/state/react";
import {
  fetchPinnedProjects,
  projectPinsCollectionDescriptor,
  projectsCollectionDescriptor,
  isWorkspaceSyncCollectionReady,
} from "@sigo/workspaces/client";
import {
  projectLinkReference,
  type PinnedProject,
  type ProjectPin,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useMatch } from "@tanstack/react-router";
import { useEffect, useLayoutEffect } from "react";

import type { SplitSidebarSection } from "../../ui/index.ts";
import { useAccountTransport } from "../account/account-transport.ts";
import { useActiveWorkspaceTasksBridge, useCollectionRows } from "../tasks/index.ts";
import { ProjectIcon } from "./projects/project-visuals.tsx";
import { useLinkedWorkspaces } from "./use-known-workspaces.ts";
import { projectLink } from "./workspaces-links.ts";

const emptyPins: readonly ProjectPin[] = [];
const emptyProjects: readonly WorkspaceProject[] = [];

type Group = { workspaceId: string; workspaceName: string; projects: PinnedProject[] };

function activeGroup(
  workspace: { id: string; name: string } | undefined,
  projects: readonly WorkspaceProject[],
  pins: readonly ProjectPin[],
): Group | undefined {
  if (!workspace) return;
  const ids = new Set(pins.map(({ projectId }) => projectId));
  return {
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    projects: projects
      .filter(({ id, deletedAt }) => deletedAt === null && ids.has(id))
      .map(({ id, shortId, name, icon, color }) => ({ id, shortId, name, icon, color })),
  };
}

function withActiveGroup(groups: Group[], active: Group | undefined) {
  if (!active) return groups;
  const others = groups.filter(({ workspaceId }) => workspaceId !== active.workspaceId);
  return active.projects.length ? [...others, active] : others;
}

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
  const client = useQueryClient();
  const queryKey = queryKeys.service(origin ?? "", "workspaces", "pinned-projects", accountId);
  const ready =
    session &&
    isWorkspaceSyncCollectionReady(session.getCollection(projectPinsCollectionDescriptor)) &&
    isWorkspaceSyncCollectionReady(session.getCollection(projectsCollectionDescriptor));
  const workspace = ready ? bridge?.workspace : undefined;
  const active = activeGroup(workspace, projects, pins);
  const { data, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) => (transport ? fetchPinnedProjects(transport, signal) : []),
    enabled: Boolean(transport),
    refetchInterval: 30_000,
    refetchOnWindowFocus: "always",
  });
  // Keep the account list current when switching Workspaces or returning home.
  useEffect(() => {
    if (origin) void refetch();
  }, [activeId, origin, refetch]);
  // Preserve the last local projection across a route change even if the account query fails offline.
  useLayoutEffect(() => {
    if (!origin || !workspace) return;
    const key = queryKeys.service(origin, "workspaces", "pinned-projects", accountId);
    const group = activeGroup(workspace, projects, pins);
    client.setQueryData<Group[]>(key, (groups) => withActiveGroup(groups ?? [], group));
  }, [client, accountId, origin, workspace, pins, projects]);
  const { list: workspaces } = useLinkedWorkspaces();
  const page = useMatch({
    from: "/_shell/$",
    shouldThrow: false,
    select: (match) => match.context.page,
  });
  if (!transport) return;
  const visible = withActiveGroup(client.getQueryData<Group[]>(queryKey) ?? data ?? [], active);
  if (!visible.length) return;
  return {
    slot: "sidebar-projects",
    title: "Projects",
    content: visible.flatMap(({ workspaceId, workspaceName, projects: rows }) =>
      rows.map((project) => {
        const address = workspaces?.find((workspace) => workspace.id === workspaceId)?.address;
        return (
          address && (
            <Link
              key={workspaceId + ":" + project.id}
              {...projectLink(address, project)}
              title={project.name}
              aria-current={
                page?.kind === "project" &&
                page.address === address &&
                page.project === projectLinkReference(project)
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
          )
        );
      }),
    ),
  };
}
