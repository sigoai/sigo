import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import { Link } from "@tanstack/react-router";
import { Box, ChevronRight, Plus } from "lucide-react";
import { useState } from "react";

import { Button, cn } from "../../../ui/index.ts";
import { formatShortDueDate, TaskOwnerAvatar } from "../../tasks/task-glyphs.tsx";
import { projectLink } from "../workspaces-links.ts";
import {
  groupProjects,
  isProjectOverdue,
  projectGroupLabels,
  projectGroups,
  type ProjectGroup,
} from "./project-model.ts";
import { ProjectIcon, ProjectProgressRing, ProjectStatusIcon } from "./project-visuals.tsx";
import { emptyProjectMetrics, useProjectTaskMetrics } from "./workspace-projects.ts";

const columns =
  "grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2.5 sm:grid-cols-[minmax(0,1fr)_1.75rem_5.25rem_5.75rem_2.75rem]";

export function NewProjectButton({ onClick }: { onClick: () => void }) {
  return (
    <Button type="button" variant="primary" onClick={onClick}>
      <Plus aria-hidden="true" className="size-3.5" />
      New Project
    </Button>
  );
}

function ProjectRow({
  project,
  workspaceId,
  lead,
  metrics,
  today,
}: {
  project: WorkspaceProject;
  workspaceId: string;
  lead: WorkspaceMember | undefined;
  metrics: typeof emptyProjectMetrics;
  today: Date;
}) {
  return (
    <li data-slot="project-row">
      <Link
        {...projectLink(workspaceId, project)}
        className={cn(
          columns,
          "min-h-10 rounded-inner px-3 text-body text-fg no-underline outline-none hover:bg-fill-faint focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset",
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
          <TaskOwnerAvatar name={lead?.name} size="xs" />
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
    </li>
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
  workspaceName,
  members,
  metrics,
  onNew,
}: {
  projects: readonly WorkspaceProject[];
  workspaceId: string;
  workspaceName: string;
  members: readonly WorkspaceMember[];
  metrics: ReturnType<typeof useProjectTaskMetrics>;
  onNew?: (() => void) | undefined;
}) {
  const [closedExpanded, setClosedExpanded] = useState(false);
  const [today] = useState(() => new Date());
  if (projects.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3.5 px-10 pb-24 text-center">
        <span className="grid size-10 place-items-center rounded-inner bg-fill-regular text-fg-muted">
          <Box aria-hidden="true" className="size-5" />
        </span>
        <h1 className="m-0 text-title-lg font-semibold text-fg">
          No Projects in {workspaceName} yet
        </h1>
        <p className="m-0 max-w-105 text-body text-fg-muted">
          Projects group Tasks toward one goal. Give a Project a brief and its repositories, and
          Bots start with both.
        </p>
        {onNew && <NewProjectButton onClick={onNew} />}
      </div>
    );
  }
  const groups = groupProjects(projects);
  const openCount = projects.length - (groups.get("closed")?.length ?? 0);
  const memberById = new Map(members.map((member) => [member.accountId, member]));
  return (
    <div data-slot="project-list" className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
      <div className={cn(columns, "min-h-11 px-3 text-label text-fg-muted")}>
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
