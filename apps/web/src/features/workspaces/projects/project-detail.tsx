import {
  PROJECT_STATUS_LABELS,
  projectLinkReference,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
import { Link } from "@tanstack/react-router";
import { ChevronRight, GitBranch, Link2, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";

import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../../ui/index.ts";
import { pageHrefOr } from "../../account/page-location.ts";
import { useDesktopBridge } from "../../desktop/use-desktop-bridge.ts";
import {
  buildWorkspaceResourceShareUrl,
  copyTextToClipboard,
} from "../../tasks/task-detail-helpers.ts";
import { formatShortDueDate } from "../../tasks/task-glyphs.tsx";
import { TaskDueDatePicker, TaskOwnerPicker } from "../../tasks/task-pickers.tsx";
import { isTaskComposingKey } from "../../tasks/task-undo-stack.ts";
import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";
import { projectsLink } from "../workspaces-links.ts";
import { ProjectDeleteDialog } from "./project-delete-dialog.tsx";
import { ProjectDeletedSlot } from "./project-deleted-slot.tsx";
import type { ProjectDetailSlotProps } from "./project-detail-slot-props.ts";
import { ProjectDocumentsSlot, useProjectDocuments } from "./project-documents-slot.tsx";
import { repositorySuggestions } from "./project-model.ts";
import { ProjectCompletionBanner, ProjectOverviewSlot } from "./project-overview-slot.tsx";
import { ProjectAppearancePicker, ProjectStatusPicker } from "./project-pickers.tsx";
import { ProjectRepositories } from "./project-repositories.tsx";
import { ProjectTasksSlot } from "./project-tasks-slot.tsx";
import { ProjectIcon, ProjectProgressRing } from "./project-visuals.tsx";
import { useUpdateProject, type emptyProjectMetrics } from "./workspace-projects.ts";

function ProjectTextField({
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

function ProjectDetailActions({
  project,
  taskCount,
}: {
  project: WorkspaceProject;
  taskCount: number;
}) {
  const [deleteOpen, setDeleteOpen] = useState(false);
  const { workspace, serviceOrigin, showInfoToast, canMutate } = useWorkspaceTasksSession();
  const bridge = useDesktopBridge();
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
      const clipboard = bridge?.clipboard;
      const copied = clipboard
        ? await clipboard.writeText(url).then(() => true)
        : await copyTextToClipboard(url);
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
          {canMutate && (
            <DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)}>
              <Trash2 aria-hidden="true" /> Delete Project...
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {canMutate && (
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

function ProjectProperties({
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
      {canMutate ? (
        <>
          <ProjectStatusPicker
            value={project.status}
            onChange={(status) => updateProject({ status })}
          />
          <TaskOwnerPicker
            labelKind="Lead"
            value={project.leadAccountId}
            members={members}
            onChange={(leadAccountId) => updateProject({ leadAccountId })}
          />
          <TaskDueDatePicker
            labelKind="Target date"
            value={project.targetDate}
            onChange={(targetDate) => updateProject({ targetDate })}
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
          <span className="px-2 py-1">
            <span className="sr-only">Target date </span>
            {project.targetDate ? formatShortDueDate(project.targetDate) : "No date"}
          </span>
        </>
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

export function ProjectDetail({
  project,
  projects,
  metrics,
}: {
  project: WorkspaceProject;
  projects: readonly WorkspaceProject[];
  metrics: typeof emptyProjectMetrics;
}) {
  const workspaceContext = useWorkspaceTasksSession();
  const { workspace, canMutate, openNewTask } = workspaceContext;
  const [tab, setTab] = useState("overview");
  const update = useUpdateProject();
  const props: ProjectDetailSlotProps = {
    project,
    workspaceContext,
    metrics,
    updateProject: (patch) => update(project.id, patch),
  };
  const { items: workspaceDocuments, documents } = useProjectDocuments(props);
  if (project.deletedAt !== null) return <ProjectDeletedSlot {...props} />;
  return (
    <article
      data-slot="project-detail"
      className={cn(
        "@container min-h-0 flex-1 px-5 pt-3",
        tab === "tasks" ? "flex flex-col overflow-hidden" : "overflow-y-auto",
      )}
    >
      <header data-slot="project-detail-header" className="flex flex-col gap-3.5">
        <div className="flex min-h-6.5 items-center justify-between gap-2">
          <nav
            aria-label="Breadcrumb"
            className="flex min-w-0 items-center gap-1.5 text-label text-fg-muted"
          >
            <Link
              {...projectsLink(workspace.id)}
              className="rounded-inner text-fg-muted no-underline hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              Projects
            </Link>
            <ChevronRight aria-hidden="true" className="size-3 shrink-0" />
            <span aria-current="page" className="truncate">
              {project.name}
            </span>
          </nav>
          <div className="flex flex-none items-center gap-1.5">
            <ProjectDetailActions project={project} taskCount={metrics.taskCount} />
            {canMutate && tab === "tasks" && (
              <Button
                size="small"
                variant="accent"
                onClick={() => openNewTask(undefined, project.id)}
              >
                <Plus aria-hidden="true" className="size-3" />
                New Task
              </Button>
            )}
          </div>
        </div>
        <div className="flex items-start gap-3">
          {canMutate ? (
            <ProjectAppearancePicker
              icon={project.icon}
              color={project.color}
              onIconChange={(icon) => props.updateProject({ icon })}
              onColorChange={(color) => props.updateProject({ color })}
            />
          ) : (
            <ProjectIcon icon={project.icon} color={project.color} className="size-8" />
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            <h1
              aria-label={project.name}
              className="m-0 text-title-lg font-semibold wrap-break-word text-fg"
            >
              <ProjectTextField
                key={String(canMutate)}
                label="Project name"
                value={project.name}
                canMutate={canMutate}
                onCommit={(name) => props.updateProject({ name })}
              />
            </h1>
            {(project.summary || canMutate) && (
              <p className="m-0 text-body wrap-break-word text-fg-muted">
                <ProjectTextField
                  key={String(canMutate)}
                  label="Summary"
                  value={project.summary}
                  canMutate={canMutate}
                  onCommit={(summary) => props.updateProject({ summary })}
                />
              </p>
            )}
          </div>
        </div>
        <ProjectProperties {...props} projects={projects} />
        <ProjectCompletionBanner {...props} />
      </header>
      <Tabs
        value={tab}
        onValueChange={setTab}
        className={cn("mt-3.5", tab === "tasks" && "min-h-0 flex-1")}
      >
        <TabsList
          variant="line"
          aria-label="Project tabs"
          className="w-full justify-start border-b border-line-hair pb-1"
        >
          <TabsTrigger value="overview" className="flex-none px-2 font-medium">
            Overview
          </TabsTrigger>
          <TabsTrigger value="tasks" className="flex-none px-2 font-medium">
            Tasks <span className="text-fg-subtle tabular-nums">{String(metrics.taskCount)}</span>
          </TabsTrigger>
          <TabsTrigger value="documents" className="flex-none px-2 font-medium">
            Documents <span className="text-fg-subtle tabular-nums">{documents.length}</span>
          </TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <ProjectOverviewSlot {...props} />
        </TabsContent>
        <TabsContent value="tasks" className="flex min-h-0 flex-col data-[state=inactive]:hidden">
          <ProjectTasksSlot {...props} />
        </TabsContent>
        <TabsContent value="documents">
          <ProjectDocumentsSlot {...props} items={workspaceDocuments} documents={documents} />
        </TabsContent>
      </Tabs>
    </article>
  );
}
