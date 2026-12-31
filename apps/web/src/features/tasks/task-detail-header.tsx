import type { WorkspaceProject } from "@sigo/workspaces/contract";
import { MoreHorizontal } from "lucide-react";
import type { ReactNode } from "react";

import {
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
import {
  TASK_RELATION_COMMANDS,
  taskParentCommandTitle,
  type TaskParentCommandId,
} from "./task-move-commands.ts";
import { TaskProjectOptions } from "./task-project-picker.tsx";

export function TaskDetailHeader({
  workspaceName,
  project,
  displayIdentifier,
  pendingNumber,
  ancestors,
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
  readonly ancestors: ReactNode;
  readonly menuOpen: boolean;
  readonly onMenuOpenChange: (open: boolean) => void;
  readonly copyLinkHint: ReactNode;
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
    <header data-slot="task-header" className="flex h-11 flex-none items-center gap-2 pr-3 pl-4">
      <nav
        aria-label="Breadcrumb"
        className="flex min-w-0 items-center gap-1.5 text-body text-fg-subtle"
      >
        <button
          type="button"
          onClick={project && onOpenProject ? () => onOpenProject(project) : onCloseTask}
          className="cursor-pointer truncate rounded-inner border-0 bg-transparent px-1 py-0.5 text-body text-fg-muted outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          {project?.name ?? workspaceName}
        </button>
        {ancestors}
        <span aria-hidden="true">/</span>
        <span
          aria-current="page"
          {...(pendingNumber && { "aria-label": "Number pending" })}
          className={
            pendingNumber
              ? "flex-none text-fg-subtle tabular-nums"
              : "flex-none text-fg-muted tabular-nums"
          }
        >
          {displayIdentifier}
        </span>
      </nav>

      <span className="flex-1" />

      {showHistory && (
        <button
          type="button"
          className="shrink-0 rounded-capsule px-2 py-1 text-label text-fg hover:bg-fill-hover"
          onClick={showHistory}
        >
          Earlier versions
        </button>
      )}
      <DropdownMenu open={menuOpen} onOpenChange={onMenuOpenChange}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="More actions"
            className="grid size-7.5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-selected"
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
