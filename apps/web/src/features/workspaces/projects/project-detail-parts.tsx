import {
  PROJECT_STATUS_LABELS,
  projectLinkReference,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
import { Ban, History, Link2, MoreHorizontal, Pause, Pencil, Trash2 } from "lucide-react";
import { useRef } from "react";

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
import { pageHrefOr } from "../../account/page-location.ts";
import {
  buildWorkspaceResourceShareUrl,
  copyTextToClipboard,
} from "../../tasks/task-detail-helpers.ts";
import { formatShortDueDate } from "../../tasks/task-glyphs.tsx";
import { TaskDueDatePicker, ProjectLeadPicker } from "../../tasks/task-pickers.tsx";
import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";
import type { ProjectDetailSlotProps } from "./project-detail-slot-props.ts";
import { repositorySuggestions } from "./project-model.ts";
import { ProjectRepositories } from "./project-repositories.tsx";
import { mayManageProject, useProjectLifecycleActions } from "./workspace-projects.ts";

export function ProjectDetailActions({
  project,
  updateProject,
  editName,
  openActivity,
}: Pick<ProjectDetailSlotProps, "project" | "updateProject"> & {
  editName: () => void;
  openActivity: () => void;
}) {
  const editOnClose = useRef(false);
  const { deleteProject } = useProjectLifecycleActions();
  const context = useWorkspaceTasksSession();
  const { workspace, serviceOrigin, showInfoToast, canMutate } = context;
  const active = project.status === "planned" || project.status === "in_progress";
  const canManage = mayManageProject(project, context);
  async function copyLink() {
    const href = new URL(pageHrefOr("https://sigo.sh/"));
    const service = href.searchParams.get("service");
    const base = new URL("/", href);
    if (service) base.searchParams.set("service", service);
    const url = buildWorkspaceResourceShareUrl(
      base.href,
      workspace.id,
      { kind: "project", id: projectLinkReference(project) },
      { serviceOrigin },
    );
    try {
      const copied = await copyTextToClipboard(url);
      if (copied) {
        showInfoToast(`Copied link to ${project.name}`);
        return;
      }
    } catch {
      // The clipboard can be unavailable or denied by the browser.
    }
    showInfoToast("Could not copy the Project link.");
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="small" iconOnly aria-label="Project actions">
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        aria-label="Project actions"
        onCloseAutoFocus={(event) => {
          if (!editOnClose.current) return;
          editOnClose.current = false;
          event.preventDefault();
          editName();
        }}
      >
        <DropdownMenuItem onSelect={() => void copyLink()}>
          <Link2 aria-hidden="true" /> Copy link
        </DropdownMenuItem>
        {canMutate && (
          <DropdownMenuItem
            onSelect={() => {
              editOnClose.current = true;
            }}
          >
            <Pencil aria-hidden="true" /> Change name and icon…
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={openActivity}>
          <History aria-hidden="true" /> Activity
        </DropdownMenuItem>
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
        {progress.total
          ? `${String(progress.completed)} of ${String(progress.total)} outcomes met`
          : "No outcomes yet"}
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
