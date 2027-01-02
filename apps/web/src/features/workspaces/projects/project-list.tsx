import {
  PROJECT_STATUS_LABELS,
  type WorkspaceMember,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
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
  isClosedProject,
  isProjectOverdue,
  projectGoalSentences,
  projectGroups,
  projectProgressLabel,
} from "./project-model.ts";
import {
  ProjectPinButton,
  ProjectPinMenuItem,
  usePinnedProjectIds,
  useProjectPin,
} from "./project-pin.tsx";
import { ProjectIcon, ProjectStatusIcon } from "./project-visuals.tsx";
import { useCopyProjectLink } from "./use-copy-project-link.ts";
import { emptyProjectMetrics, useProjectTaskMetrics } from "./workspace-projects.ts";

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
  const goal = projectGoalSentences(project.summary).containing(0)?.segment;
  const overdue = isProjectOverdue(project, today);
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <li
          data-slot="project-row"
          className="group/project flex items-center gap-4 rounded-row pr-3 hover:bg-fill-faint data-[state=open]:bg-fill-faint"
        >
          <Link
            {...projectLink(workspaceId, project)}
            className="grid min-h-10 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-inner py-1 pl-4 text-body text-fg no-underline outline-none focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset @md:grid-cols-[minmax(0,1fr)_auto_7rem_2rem]"
          >
            <span className="flex min-w-0 items-center gap-3">
              <ProjectIcon icon={project.icon} color={project.color} />
              <span className="font-medium wrap-anywhere">{project.name}</span>
              {goal && (
                <span className="hidden min-w-0 truncate text-fg-subtle @3xl:inline">{goal}</span>
              )}
            </span>
            <span className="pl-8.5 text-label text-fg-muted tabular-nums @md:pl-0 @md:text-right">
              {projectProgressLabel(metrics.progress)}
            </span>
            <span
              className={cn(
                "text-right text-label tabular-nums",
                overdue ? "font-medium text-fg" : "text-fg-muted",
              )}
            >
              {project.targetDate && (
                <time dateTime={project.targetDate}>
                  {overdue && "Overdue "}
                  {formatShortDueDate(project.targetDate)}
                </time>
              )}
            </span>
            <span className="col-start-2 row-start-1 flex justify-end @md:col-start-4">
              <TaskAssigneeAvatar label="Lead" name={lead?.name} />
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
  const [showFinished, setShowFinished] = useState(false);
  const [today] = useState(() => new Date());
  if (projects.length === 0) {
    return (
      <EmptyPage
        art="folder"
        title="What are you working toward?"
        detail="Write a goal, then add what has to be true when it is met."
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
  const finished = (groups.get("completed")?.length ?? 0) + (groups.get("canceled")?.length ?? 0);
  const memberById = new Map(members.map((member) => [member.accountId, member]));
  return (
    <div
      data-slot="project-list"
      className="@container min-h-0 flex-1 overflow-y-auto px-3 pt-1 pb-6"
    >
      <h1 className="sr-only">Projects</h1>
      {projectGroups.map((group) => {
        const items = groups.get(group);
        if (!items || (isClosedProject(group) && !showFinished)) return null;
        return (
          <section key={group} aria-label={PROJECT_STATUS_LABELS[group]} className="mt-2.5">
            <h2 className="m-0 flex h-8 items-center gap-3 pl-4 text-body font-semibold text-fg">
              <span className="grid w-5.5 place-items-center">
                <ProjectStatusIcon status={group} />
              </span>
              {PROJECT_STATUS_LABELS[group]}
              <span className="font-normal text-fg-subtle tabular-nums">
                {String(items.length)}
              </span>
            </h2>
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
          </section>
        );
      })}
      {finished > 0 && (
        <button
          type="button"
          aria-expanded={showFinished}
          onClick={() => setShowFinished(!showFinished)}
          className="mt-3.5 ml-1 flex h-8 cursor-pointer items-center gap-1.5 rounded-row px-3 text-body text-fg-subtle hover:bg-fill-faint focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          {showFinished ? "Hide finished" : `Show ${String(finished)} finished`}
          <ChevronRight aria-hidden="true" className={cn("size-3", showFinished && "rotate-90")} />
        </button>
      )}
    </div>
  );
}
