import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowUpRight, ChevronRight, Link2 } from "lucide-react";
import { useState } from "react";

import {
  Button,
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  EmptyPage,
} from "../../../ui/index.ts";
import { formatShortDueDate, TaskAssigneeAvatar } from "../../tasks/task-glyphs.tsx";
import { projectLink } from "../workspaces-links.ts";
import {
  groupProjects,
  isProjectOverdue,
  projectGroupLabels,
  projectGroups,
  type ProjectGroup,
} from "./project-model.ts";
import {
  ProjectPinButton,
  ProjectPinMenuItem,
  usePinnedProjectIds,
  useProjectPin,
} from "./project-pin.tsx";
import { ProjectIcon, ProjectProgressRing, ProjectStatusIcon } from "./project-visuals.tsx";
import { useCopyProjectLink } from "./use-copy-project-link.ts";
import { emptyProjectMetrics, useProjectTaskMetrics } from "./workspace-projects.ts";

const columns =
  "grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2.5 sm:grid-cols-[minmax(0,1fr)_1.75rem_5.25rem_5.75rem_2.75rem]";

function ProjectRow({
  project,
  pinned,
  workspaceId,
  lead,
  metrics,
  today,
}: {
  project: WorkspaceProject;
  pinned: boolean;
  workspaceId: string;
  lead: WorkspaceMember | undefined;
  metrics: typeof emptyProjectMetrics;
  today: Date;
}) {
  const pin = useProjectPin(project.id, pinned);
  const copyLink = useCopyProjectLink(project);
  const navigate = useNavigate();
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <li
          data-slot="project-row"
          className="group/project flex items-center rounded-row hover:bg-fill-faint data-[state=open]:bg-fill-faint"
        >
          <Link
            {...projectLink(workspaceId, project)}
            className={cn(
              columns,
              "min-h-10 min-w-0 flex-1 rounded-inner px-3 text-body text-fg no-underline outline-none focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset",
            )}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <ProjectIcon icon={project.icon} color={project.color} />
              <span className="truncate font-medium">{project.name}</span>
              {project.summary && (
                <span className="min-w-0 truncate text-fg-muted">{project.summary}</span>
              )}
            </span>
            <span className="hidden sm:flex sm:justify-center">
              <TaskAssigneeAvatar label="Lead" name={lead?.name} size="xs" />
            </span>
            <span
              className={cn(
                "hidden text-label tabular-nums sm:inline",
                isProjectOverdue(project, today) ? "text-danger" : "text-fg-muted",
              )}
            >
              {project.targetDate ? (
                <time dateTime={project.targetDate}>{formatShortDueDate(project.targetDate)}</time>
              ) : (
                "No date"
              )}
            </span>
            <span className="inline-flex items-center gap-1.5 text-label text-fg-muted tabular-nums">
              <ProjectProgressRing ratio={metrics.progress.ratio} />
              {metrics.progress.ratio === null
                ? "\u2014"
                : `${String(Math.round(metrics.progress.ratio * 100))}%`}
            </span>
            <span
              className="text-right text-label text-fg-muted tabular-nums"
              aria-label={`${String(metrics.taskCount)} Tasks`}
            >
              {String(metrics.taskCount)}
            </span>
          </Link>
          {pin && <ProjectPinButton pin={pin} row />}
        </li>
      </ContextMenuTrigger>
      <ContextMenuContent aria-label={project.name} className="w-52">
        <ContextMenuItem onSelect={() => void navigate(projectLink(workspaceId, project))}>
          <ArrowUpRight aria-hidden="true" /> Open
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void copyLink()}>
          <Link2 aria-hidden="true" /> Copy link
        </ContextMenuItem>
        {pin && <ProjectPinMenuItem pin={pin} contextMenu />}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function GroupLabel({ group, count }: { group: ProjectGroup; count: number }) {
  return (
    <>
      <ProjectStatusIcon status={group} />
      <span className="font-semibold text-fg">{projectGroupLabels[group]}</span>
      <span className="text-fg-subtle tabular-nums">{String(count)}</span>
    </>
  );
}

export function ProjectList({
  projects,
  workspaceId,
  members,
  metrics,
  onNew,
}: {
  projects: readonly WorkspaceProject[];
  workspaceId: string;
  members: readonly WorkspaceMember[];
  metrics: ReturnType<typeof useProjectTaskMetrics>;
  onNew?: (() => void) | undefined;
}) {
  const pinnedIds = usePinnedProjectIds();
  const [closedExpanded, setClosedExpanded] = useState(false);
  const [today] = useState(() => new Date());
  if (projects.length === 0) {
    return (
      <EmptyPage
        art="folder"
        title="What are you working toward?"
        detail="A Project brings together the outcomes and Tasks for one goal."
      >
        {onNew && (
          <Button type="button" variant="primary" onClick={onNew} data-new-project>
            New Project
          </Button>
        )}
      </EmptyPage>
    );
  }
  const groups = groupProjects(projects);
  const openCount = projects.length - (groups.get("closed")?.length ?? 0);
  const memberById = new Map(members.map((member) => [member.accountId, member]));
  return (
    <div data-slot="project-list" className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
      <div className={cn(columns, "min-h-11 px-3 text-label text-fg-muted", onNew && "pr-10")}>
        <div className="flex items-center gap-2">
          <h1 className="m-0 text-body-lg font-semibold text-fg">Projects</h1>
          <span className="text-fg-subtle">{String(openCount)} open</span>
        </div>
        <span className="hidden text-center sm:inline">Lead</span>
        <span className="hidden sm:inline">Target</span>
        <span>Progress</span>
        <span className="text-right">Tasks</span>
      </div>
      {projectGroups.map((group) => {
        const items = groups.get(group);
        if (!items) return null;
        const isClosed = group === "closed";
        const header =
          "flex h-8 w-full items-center gap-2 rounded-inner bg-fill-faint px-3 text-left text-body";
        return (
          <section key={group} aria-label={projectGroupLabels[group]} className="mt-1.5">
            {isClosed ? (
              <button
                type="button"
                aria-expanded={closedExpanded}
                onClick={() => setClosedExpanded(!closedExpanded)}
                className={cn(
                  header,
                  "cursor-pointer hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus",
                )}
              >
                <ChevronRight
                  aria-hidden="true"
                  className={cn("size-3 text-fg-muted", closedExpanded && "rotate-90")}
                />
                <GroupLabel group={group} count={items.length} />
              </button>
            ) : (
              <h2 className={cn(header, "m-0")}>
                <GroupLabel group={group} count={items.length} />
              </h2>
            )}
            {(!isClosed || closedExpanded) && (
              <ul className="m-0 list-none p-0">
                {items.map((project) => (
                  <ProjectRow
                    key={project.id}
                    project={project}
                    pinned={pinnedIds.has(project.id)}
                    workspaceId={workspaceId}
                    lead={memberById.get(project.leadAccountId ?? "")}
                    metrics={metrics.get(project.id) ?? emptyProjectMetrics}
                    today={today}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
