import type { TaskRow } from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import { ChevronLeft, Link2, MoreHorizontal } from "lucide-react";
import type { ReactNode } from "react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { TaskAncestorBreadcrumbs } from "./task-ancestor-navigation.tsx";
import {
  TASK_RELATION_COMMANDS,
  taskParentCommandTitle,
  type TaskParentCommandId,
} from "./task-move-commands.ts";
import { TASK_HEADER_ICON_BUTTON_CLASS, TaskPlaceControls } from "./task-place-controls.tsx";
import { TaskProjectOptions } from "./task-project-picker.tsx";
import type { TaskPlace, TaskStep } from "./task-source-list.ts";

export function TaskDetailHeader({
  workspaceName,
  project,
  displayIdentifier,
  pendingNumber,
  ancestors,
  isNarrow,
  onOpenTask,
  scrolledTitle,
  place,
  steppedBy,
  onStep,
  menuOpen,
  onMenuOpenChange,
  copyLinkHint,
  copyIdHint,
  deleteHint,
  onCopyLink,
  onCopyId,
  canMutate,
  parentTaskId,
  canCancelTask,
  projects,
  historyPanelAvailable,
  showHistory,
  onToggleHistory,
  onCancelTask,
  onDeleteTask,
  onCloseTask,
  onOpenProject,
  onChangeProject,
  onTaskParentCommand,
}: {
  readonly workspaceName: string;
  readonly project: WorkspaceProject | undefined;
  readonly displayIdentifier: string;
  readonly pendingNumber: boolean;
  /** The top one first. */
  readonly ancestors: readonly TaskRow[];
  readonly isNarrow: boolean;
  readonly onOpenTask: (task: TaskRow) => void;
  /** The title, once it has scrolled away from the page. */
  readonly scrolledTitle: string | undefined;
  /** Where the Task is in the list it was opened from. */
  readonly place: TaskPlace | undefined;
  readonly steppedBy: TaskStep | undefined;
  readonly onStep: (step: TaskStep, fromButton: boolean) => void;
  readonly menuOpen: boolean;
  readonly onMenuOpenChange: (open: boolean) => void;
  readonly copyLinkHint: string;
  readonly copyIdHint: ReactNode;
  readonly deleteHint: ReactNode;
  readonly onCopyLink: () => void;
  readonly onCopyId: () => void;
  readonly canMutate: boolean;
  readonly parentTaskId: string | null;
  readonly canCancelTask: boolean;
  readonly projects: readonly WorkspaceProject[];
  readonly historyPanelAvailable: boolean;
  readonly showHistory: (() => void) | undefined;
  readonly onToggleHistory: () => void;
  readonly onCancelTask: () => void;
  readonly onDeleteTask: () => void;
  readonly onCloseTask: () => void;
  readonly onOpenProject: ((project: WorkspaceProject) => void) | undefined;
  readonly onTaskParentCommand: (id: TaskParentCommandId) => void;
  readonly onChangeProject: (projectId: string | null) => void;
}) {
  return (
    <header
      data-slot="task-header"
      className={cn(
        "flex h-11 flex-none items-center gap-1 border-0 border-b border-solid pr-2.5 pl-2.5",
        scrolledTitle === undefined ? "border-transparent" : "border-line-hair",
      )}
    >
      <nav
        aria-label="Breadcrumb"
        className="flex min-w-0 items-center gap-1 text-body text-fg-subtle"
      >
        <button
          type="button"
          onClick={project && onOpenProject ? () => onOpenProject(project) : onCloseTask}
          className="flex h-7 min-w-0 cursor-pointer items-center gap-1.75 rounded-capsule border-0 bg-transparent pr-2.25 pl-1.5 text-body text-fg-muted outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <ChevronLeft aria-hidden="true" className="size-3 flex-none" />
          <span className="truncate">{project?.name ?? workspaceName}</span>
        </button>
        <TaskAncestorBreadcrumbs
          ancestors={ancestors}
          foldMiddle={isNarrow || ancestors.length > 4}
          onOpenTask={onOpenTask}
        />
        <span aria-hidden="true">/</span>
        <span
          aria-current="page"
          {...(pendingNumber && { "aria-label": "Number pending" })}
          className={
            pendingNumber
              ? "flex-none px-1.75 text-fg-subtle tabular-nums"
              : "flex-none px-1.75 font-medium text-fg tabular-nums"
          }
        >
          {displayIdentifier}
        </span>
      </nav>
      {scrolledTitle !== undefined && (
        // The heading of the page has the same words.
        <span
          aria-hidden="true"
          data-slot="task-header-title"
          className="min-w-0 flex-[1_1_0] truncate font-medium text-fg"
        >
          {scrolledTitle}
        </span>
      )}

      {scrolledTitle === undefined && <span className="flex-1" />}

      {showHistory && (
        <button
          type="button"
          className="shrink-0 rounded-capsule px-2 py-1 text-label text-fg hover:bg-fill-hover"
          onClick={showHistory}
        >
          Earlier versions
        </button>
      )}
      {place && <TaskPlaceControls place={place} focused={steppedBy} onStep={onStep} />}
      <button
        type="button"
        aria-label="Copy link"
        title={`Copy link (${copyLinkHint})`}
        onClick={onCopyLink}
        className={TASK_HEADER_ICON_BUTTON_CLASS}
      >
        <Link2 aria-hidden="true" className="size-3.5" />
      </button>
      <DropdownMenu open={menuOpen} onOpenChange={onMenuOpenChange}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="More actions"
            className={cn(TASK_HEADER_ICON_BUTTON_CLASS, "data-[state=open]:bg-fill-selected")}
          >
            <MoreHorizontal aria-hidden="true" className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" aria-label="More actions" className="w-60">
          <DropdownMenuItem onSelect={onCopyLink}>
            <span>Copy link</span>
            <DropdownMenuShortcut>{copyLinkHint}</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onCopyId}>
            <span>Copy ID</span>
            <DropdownMenuShortcut>{copyIdHint}</DropdownMenuShortcut>
          </DropdownMenuItem>
          {(historyPanelAvailable || canMutate) && <DropdownMenuSeparator />}
          {historyPanelAvailable && (
            <DropdownMenuItem onSelect={onToggleHistory}>
              <span>Earlier versions</span>
            </DropdownMenuItem>
          )}
          {canMutate && parentTaskId === null && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Move to Project</DropdownMenuSubTrigger>
              <DropdownMenuSubContent aria-label="Move to Project">
                <TaskProjectOptions
                  projects={projects}
                  projectId={project?.id ?? null}
                  onChange={onChangeProject}
                />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          {canMutate && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Mark as</DropdownMenuSubTrigger>
              <DropdownMenuSubContent aria-label="Mark as">
                <DropdownMenuItem onSelect={() => onTaskParentCommand("add-existing-sub-task")}>
                  Parent of...
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onTaskParentCommand("set-task-parent")}>
                  <span>Sub-task of...</span>
                  <DropdownMenuShortcut>Shift P</DropdownMenuShortcut>
                </DropdownMenuItem>
                {parentTaskId !== null && (
                  <DropdownMenuItem onSelect={() => onTaskParentCommand("remove-task-parent")}>
                    Remove parent
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                {TASK_RELATION_COMMANDS.map(({ id, key }) => (
                  <DropdownMenuItem key={id} onSelect={() => onTaskParentCommand(id)}>
                    <span>{taskParentCommandTitle(id)}</span>
                    <DropdownMenuShortcut>{`M ${key.toUpperCase()}`}</DropdownMenuShortcut>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          {canCancelTask && (
            <DropdownMenuItem onSelect={onCancelTask}>
              <span>Cancel Task</span>
            </DropdownMenuItem>
          )}
          {canMutate && (
            <DropdownMenuItem onSelect={onDeleteTask}>
              <span>Delete Task</span>
              <DropdownMenuShortcut>{deleteHint}</DropdownMenuShortcut>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}
