import { useWorkspaceTaskStatuses, useWorkspaceTasks } from "@sigo/tasks/headless";
import { CloudOff, Plus } from "lucide-react";

import { NewTaskDialog } from "./new-task-dialog.tsx";
import { TaskListView } from "./task-list-view.tsx";
import {
  useOptionalWorkspaceTasksSession,
  useWorkspaceTasksSession,
} from "./workspace-tasks-sync-context.tsx";

// Workspace top-bar controls (DeskWorkspaceBar: Tasks tab, quiet offline pending count, + New Task CTA)
// and Workspace card body (TaskListView + NewTaskDialog) wired to WorkspaceTasksSyncProvider.

export function WorkspaceTabsPill({ workspaceName }: { readonly workspaceName: string }) {
  return (
    <div
      role="tablist"
      aria-label={`${workspaceName} tabs`}
      className="flex h-8.5 min-w-0 items-center gap-0.5 overflow-hidden rounded-capsule bg-fill-regular p-0.75"
    >
      <button
        type="button"
        role="tab"
        aria-selected="true"
        className="flex h-7 cursor-default items-center rounded-capsule border-0 bg-fill-segment-on px-3 text-body font-semibold whitespace-nowrap text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        Tasks
      </button>
    </div>
  );
}

export function WorkspaceOfflineStatus() {
  const ctx = useOptionalWorkspaceTasksSession();
  if (!ctx || !ctx.isOffline) return null;
  const { pendingCount } = ctx;

  const label =
    pendingCount > 0
      ? `Offline \u00B7 ${String(pendingCount)} ${pendingCount === 1 ? "change" : "changes"} pending`
      : "Offline";

  return (
    <span
      role="status"
      data-slot="workspace-offline-status"
      className="inline-flex flex-none items-center gap-1.5 pr-2 text-label text-fg-subtle tabular-nums"
    >
      <CloudOff aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
      <span>{label}</span>
    </span>
  );
}

export function WorkspaceNewTaskButton() {
  const ctx = useOptionalWorkspaceTasksSession();
  if (!ctx) return null;
  return <WorkspaceNewTaskButtonLoaded />;
}

function WorkspaceNewTaskButtonLoaded() {
  const { canMutate, openNewTask, session, isFirstLoad } = useWorkspaceTasksSession();
  const tasks = useWorkspaceTasks(session);
  const hasTasks = tasks.items.some((task) => task.deletedAt === null);

  // Guests never create Tasks, and the empty state carries its own centered New Task button (DeskTaskList `empty`).
  if (!canMutate || (!hasTasks && !isFirstLoad)) return null;

  return (
    <button
      type="button"
      aria-keyshortcuts="C"
      onClick={openNewTask}
      className="inline-flex h-7.5 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-accent pr-3.5 pl-3 text-body font-semibold text-fg-on-accent outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      <Plus aria-hidden="true" className="size-3" strokeWidth={2} />
      <span>New Task</span>
    </button>
  );
}

export function WorkspaceTasksCardContent(props: {
  readonly selectedTaskKey?: string | undefined;
  readonly onOpenTask: (taskKey: string) => void;
  readonly onCloseTask: () => void;
}) {
  const ctx = useOptionalWorkspaceTasksSession();
  if (!ctx) return null;
  return <WorkspaceTasksCardLoaded {...props} />;
}

function WorkspaceTasksCardLoaded({
  selectedTaskKey,
  onOpenTask,
  onCloseTask,
}: {
  readonly selectedTaskKey?: string | undefined;
  readonly onOpenTask: (taskKey: string) => void;
  readonly onCloseTask: () => void;
}) {
  const {
    workspace,
    serviceOrigin,
    session,
    members,
    canMutate,
    newTaskOpen,
    setNewTaskOpen,
    createTask,
  } = useWorkspaceTasksSession();
  const statuses = useWorkspaceTaskStatuses(session);
  const tasks = useWorkspaceTasks(session);

  const selectedTask = selectedTaskKey
    ? tasks.items.find(
        (task) =>
          task.deletedAt === null &&
          (task.identifier?.toUpperCase() === selectedTaskKey.toUpperCase() ||
            task.id === selectedTaskKey),
      )
    : undefined;

  return (
    <>
      {selectedTaskKey ? (
        <section
          aria-label={selectedTask ? selectedTask.title : selectedTaskKey}
          className="flex min-h-0 w-full flex-1 flex-col gap-4 p-6"
        >
          <div className="flex items-center gap-2 text-body text-fg-muted">
            <button
              type="button"
              onClick={onCloseTask}
              className="cursor-pointer rounded-inner border-0 bg-transparent px-1.5 py-0.5 text-body text-fg-muted hover:bg-fill-regular hover:text-fg"
            >
              {workspace.name}
            </button>
            <span aria-hidden="true">/</span>
            <span className="font-medium text-fg">
              {selectedTask?.identifier ?? selectedTaskKey}
            </span>
          </div>
          <h1 className="m-0 text-headline font-semibold text-fg">
            {selectedTask ? selectedTask.title : selectedTaskKey}
          </h1>
        </section>
      ) : (
        <TaskListView onOpenTask={(task) => onOpenTask(task.identifier ?? task.id)} />
      )}

      {canMutate && (
        <NewTaskDialog
          open={newTaskOpen}
          onOpenChange={setNewTaskOpen}
          workspace={workspace}
          serviceOrigin={serviceOrigin}
          statuses={statuses.items}
          members={members}
          onCreate={(payload) => {
            createTask({
              title: payload.title,
              statusId: payload.statusId,
              priority: payload.priority,
              ownerId: payload.ownerId,
              dueDate: payload.dueDate,
            });
          }}
        />
      )}
    </>
  );
}
