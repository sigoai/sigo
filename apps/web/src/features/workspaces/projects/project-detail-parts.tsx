import { PROJECT_STATUS_LABELS, type WorkspaceProject } from "@sigo/workspaces/contract";
import { Ban, History, Link2, MoreHorizontal, Pause, Pencil, Trash2 } from "lucide-react";
import { useRef, type Ref } from "react";

import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../../ui/index.ts";
import { formatShortDueDate } from "../../tasks/task-glyphs.tsx";
import { TaskDueDatePicker, ProjectLeadPicker } from "../../tasks/task-pickers.tsx";
import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";
import type { ProjectDetailSlotProps } from "./project-detail-slot-props.ts";
import { projectProgressLabel, repositorySuggestions } from "./project-model.ts";
import {
  ProjectPinButton,
  ProjectPinMenuItem,
  usePinnedProjectIds,
  useProjectPin,
} from "./project-pin.tsx";
import { ProjectRepositories } from "./project-repositories.tsx";
import { useCopyProjectLink } from "./use-copy-project-link.ts";
import { mayManageProject, useProjectLifecycleActions } from "./workspace-projects.ts";

export function ProjectDetailActions({
  project,
  updateProject,
  editName,
  openActivity,
  triggerRef,
}: Pick<ProjectDetailSlotProps, "project" | "updateProject"> & {
  editName: () => void;
  openActivity: () => void;
  triggerRef: Ref<HTMLButtonElement>;
}) {
  const onClose = useRef<(() => void) | null>(null);
  const { deleteProject } = useProjectLifecycleActions();
  const context = useWorkspaceTasksSession();
  const { canMutate } = context;
  const active = project.status === "planned" || project.status === "in_progress";
  const canManage = mayManageProject(project, context);
  const pin = useProjectPin(project.id, usePinnedProjectIds().has(project.id));
  const copyLink = useCopyProjectLink(project);
  return (
    <>
      {pin && <ProjectPinButton pin={pin} />}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={triggerRef}
            variant="ghost"
            size="small"
            iconOnly
            aria-label="Project actions"
          >
            <MoreHorizontal aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          aria-label="Project actions"
          onCloseAutoFocus={(event) => {
            const action = onClose.current;
            if (!action) return;
            onClose.current = null;
            event.preventDefault();
            action();
          }}
        >
          <DropdownMenuItem onSelect={() => void copyLink()}>
            <Link2 aria-hidden="true" /> Copy link
          </DropdownMenuItem>
          {canMutate && (
            <DropdownMenuItem
              onSelect={() => {
                onClose.current = editName;
              }}
            >
              <Pencil aria-hidden="true" /> Change name and icon…
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onSelect={() => {
              onClose.current = openActivity;
            }}
          >
            <History aria-hidden="true" /> Activity
          </DropdownMenuItem>
          {pin && <ProjectPinMenuItem pin={pin} />}
          {canManage && (
            <>
              {active && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => updateProject({ status: "paused" })}>
                    <Pause aria-hidden="true" /> Pause Project
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => updateProject({ status: "canceled" })}>
                    <Ban aria-hidden="true" /> Cancel Project
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => deleteProject(project.id)}>
                <Trash2 aria-hidden="true" /> Delete
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

export function ProjectProperties({
  workspaceContext,
  project,
  metrics,
  updateProject,
  projects,
}: ProjectDetailSlotProps & {
  projects: readonly WorkspaceProject[];
}) {
  const { canMutate, members } = workspaceContext;
  const lead = project.leadAccountId
    ? (members.find((member) => member.accountId === project.leadAccountId)?.name ??
      "Former member")
    : "Unassigned";
  const repositories = project.repositories.map((repo) => repo.slice(repo.indexOf("/") + 1));
  const progress = metrics.progress;
  return (
    <div
      role="group"
      aria-label="Project properties"
      className="grid grid-cols-[6rem_minmax(0,1fr)] items-center justify-items-start gap-y-1 text-body text-fg"
    >
      <span className="text-label text-fg-muted">Progress</span>
      <span className="min-h-6.5 content-center tabular-nums">
        {projectProgressLabel(progress)}
      </span>
      <span className="text-label text-fg-muted">Lead</span>
      {mayManageProject(project, workspaceContext) ? (
        <ProjectLeadPicker
          value={project.leadAccountId}
          members={members}
          onChange={(leadAccountId) => updateProject({ leadAccountId })}
        />
      ) : (
        <span>{lead}</span>
      )}
      <span className="text-label text-fg-muted">Target</span>
      {canMutate ? (
        <TaskDueDatePicker
          labelKind="Target date"
          value={project.targetDate}
          onChange={(targetDate) => updateProject({ targetDate })}
        />
      ) : (
        <span>{project.targetDate ? formatShortDueDate(project.targetDate) : "No date"}</span>
      )}
      <span className="text-label text-fg-muted">Works in</span>
      {canMutate ? (
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="small"
              aria-label={`Edit repositories: ${repositories.join(", ") || "Add"}`}
              className="h-auto min-h-6.5 justify-start px-1 text-left text-body font-normal"
            >
              <span className="wrap-anywhere whitespace-pre-line">
                {repositories.join("\n") || "Add"}
              </span>
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            aria-label="Edit repositories"
            className="w-96 max-w-(--radix-popover-content-available-width)"
          >
            <ProjectRepositories
              value={project.repositories}
              suggestions={repositorySuggestions(projects, project.id)}
              onChange={(repositories) => updateProject({ repositories })}
            />
          </PopoverContent>
        </Popover>
      ) : (
        <span className="wrap-anywhere whitespace-pre-line">
          {repositories.join("\n") || "None"}
        </span>
      )}
      <span className="text-label text-fg-muted">Status</span>
      <span>{PROJECT_STATUS_LABELS[project.status]}</span>
    </div>
  );
}
