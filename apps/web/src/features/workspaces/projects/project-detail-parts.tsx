import {
  PROJECT_STATUS_LABELS,
  projectLinkReference,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
import { GitBranch, History, Link2, MoreHorizontal, Trash2 } from "lucide-react";
import { useRef, useState } from "react";

import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  cn,
} from "../../../ui/index.ts";
import { pageHrefOr } from "../../account/page-location.ts";
import {
  buildWorkspaceResourceShareUrl,
  copyTextToClipboard,
} from "../../tasks/task-detail-helpers.ts";
import { formatShortDueDate } from "../../tasks/task-glyphs.tsx";
import { TaskDueDatePicker, ProjectLeadPicker } from "../../tasks/task-pickers.tsx";
import { isTaskComposingKey } from "../../tasks/task-undo-stack.ts";
import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";
import { ProjectDeleteDialog } from "./project-delete-dialog.tsx";
import type { ProjectDetailSlotProps } from "./project-detail-slot-props.ts";
import { repositorySuggestions } from "./project-model.ts";
import { ProjectStatusPicker } from "./project-pickers.tsx";
import { ProjectRepositories } from "./project-repositories.tsx";
import { ProjectProgressRing } from "./project-visuals.tsx";
import { mayManageProject } from "./workspace-projects.ts";

export function ProjectTextField({
  value,
  label,
  onCommit,
  canMutate,
}: {
  value: string;
  label: "Project name" | "Summary";
  onCommit: (value: string) => boolean;
  canMutate: boolean;
}) {
  const [draft, setDraft] = useState<{ original: string; value: string } | null>(null);
  const cancelBlur = useRef(false);
  const restoreFocus = useRef(false);
  const isName = label === "Project name";
  const placeholder = isName ? "Project name" : "Add a short summary...";
  if (!canMutate) return value;

  function commit() {
    if (draft === null) return true;
    const next = draft.value.trim();
    if (next !== draft.original && next !== value && !onCommit(next)) return false;
    setDraft(null);
    return true;
  }

  if (draft !== null) {
    return (
      <input
        aria-label={label}
        value={draft.value}
        placeholder={placeholder}
        maxLength={isName ? 120 : 300}
        className="w-full min-w-0 rounded-inner bg-transparent ring-1 ring-line-focus outline-none"
        ref={(field) => {
          if (field) field.focus();
        }}
        onChange={(event) => setDraft({ ...draft, value: event.target.value })}
        onBlur={() => {
          if (!cancelBlur.current) commit();
          cancelBlur.current = false;
        }}
        onKeyDown={(event) => {
          if (isTaskComposingKey(event)) return;
          if (event.key === "Enter" && commit()) {
            cancelBlur.current = true;
            restoreFocus.current = true;
            event.preventDefault();
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            cancelBlur.current = true;
            restoreFocus.current = true;
            setDraft(null);
          }
        }}
      />
    );
  }
  return (
    <button
      type="button"
      ref={(button) => {
        if (!button || !restoreFocus.current) return;
        restoreFocus.current = false;
        button.focus();
      }}
      aria-label={isName ? `Edit Project name: ${value}` : `Edit summary: ${value || placeholder}`}
      className={cn(
        "min-h-6.5 max-w-full cursor-pointer rounded-inner text-left wrap-break-word hover:bg-fill-faint focus-visible:ring-2 focus-visible:ring-line-focus",
        !value && "text-fg-subtle",
      )}
      onClick={() => {
        cancelBlur.current = false;
        setDraft({ original: value, value });
      }}
    >
      {value || placeholder}
    </button>
  );
}

export function ProjectDetailActions({
  project,
  taskCount,
  openVersions,
}: {
  openVersions: () => void;
  project: WorkspaceProject;
  taskCount: number;
}) {
  const [deleteOpen, setDeleteOpen] = useState(false);
  const context = useWorkspaceTasksSession();
  const { workspace, serviceOrigin, showInfoToast } = context;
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
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="small" iconOnly aria-label="Project actions">
            <MoreHorizontal aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" aria-label="Project actions">
          <DropdownMenuItem onSelect={() => void copyLink()}>
            <Link2 aria-hidden="true" /> Copy link
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={openVersions}>
            <History aria-hidden="true" /> Earlier versions
          </DropdownMenuItem>
          {canManage && (
            <DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)}>
              <Trash2 aria-hidden="true" /> Delete Project...
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {canManage && (
        <ProjectDeleteDialog
          project={project}
          taskCount={taskCount}
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
        />
      )}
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
  const firstRepo = project.repositories[0];
  const repoName = firstRepo ? firstRepo.slice(firstRepo.indexOf("/") + 1) : "Repositories";
  const repoCount = project.repositories.length;
  const progress = metrics.progress;
  return (
    <div
      role="group"
      aria-label="Project properties"
      className="flex flex-wrap items-center gap-1.5 text-label text-fg"
    >
      {mayManageProject(project, workspaceContext) ? (
        <>
          <ProjectStatusPicker
            value={project.status}
            onChange={(status) => updateProject({ status })}
          />
          <ProjectLeadPicker
            value={project.leadAccountId}
            members={members}
            onChange={(leadAccountId) => updateProject({ leadAccountId })}
          />
        </>
      ) : (
        <>
          <span className="px-2 py-1">
            <span className="sr-only">Status </span>
            {PROJECT_STATUS_LABELS[project.status]}
          </span>
          <span className="px-2 py-1">
            <span className="sr-only">Lead </span>
            {lead}
          </span>
        </>
      )}
      {canMutate ? (
        <TaskDueDatePicker
          labelKind="Target date"
          value={project.targetDate}
          onChange={(targetDate) => updateProject({ targetDate })}
        />
      ) : (
        <span className="px-2 py-1">
          <span className="sr-only">Target date </span>
          {project.targetDate ? formatShortDueDate(project.targetDate) : "No date"}
        </span>
      )}
      <span className="inline-flex items-center gap-1.5 px-2 py-1 tabular-nums">
        <span className="sr-only">Progress </span>
        <ProjectProgressRing ratio={progress.ratio} />
        {String(progress.completed)} of {String(progress.total)}
      </span>
      {canMutate ? (
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="secondary"
              size="small"
              aria-label={`Edit repositories: ${repoName}${repoCount > 1 ? ` +${String(repoCount - 1)}` : ""}`}
              className="max-w-full"
            >
              <GitBranch aria-hidden="true" className="size-3.5 text-fg-subtle" />
              <span className="truncate">{repoName}</span>
              {repoCount > 1 && <span className="text-fg-muted">+{String(repoCount - 1)}</span>}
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
        <span className="min-w-0 truncate px-2 py-1" title={project.repositories.join(", ")}>
          <span className="sr-only">Repositories </span>
          {firstRepo ? repoName : "None"}
          {repoCount > 1 && ` +${String(repoCount - 1)}`}
        </span>
      )}
    </div>
  );
}
