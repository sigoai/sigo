import { getDeletedTaskInfo } from "@sigo/tasks/client";
import { parseTaskIdentifier, type DeletedTaskInfo, type TaskRow } from "@sigo/tasks/contract";
import { useWorkspaceTaskStatuses, useWorkspaceTasks } from "@sigo/tasks/headless";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import { CloudOff, CloudUpload, Plus } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { Tabs, TabsList, TabsTrigger } from "../../ui/index.ts";
import {
  isActiveProject,
  useWorkspaceProjects,
} from "../workspaces/projects/workspace-projects.ts";
import { NewTaskDialog } from "./new-task-dialog.tsx";
import { TaskDeletedView } from "./task-deleted-view.tsx";
import { TaskDetailCollabShell } from "./task-detail-collab-shell.tsx";
import { TaskListView } from "./task-list-view.tsx";
import {
  useOptionalWorkspaceTasksSession,
  useWorkspaceTasksSession,
} from "./workspace-tasks-sync-context.tsx";

// Workspace top-bar controls (DeskWorkspaceBar: Tasks tab, quiet offline pending count, + New Task CTA)
// and Workspace card body (TaskListView, TaskDetailView, TaskDeletedView, NewTaskDialog) wired to
// WorkspaceTasksSyncProvider (SIGO-653 / SIGO-654).

export function WorkspaceTabsPill({
  workspaceName,
  tab,
  onTabChange,
}: {
  readonly workspaceName: string;
  readonly tab: "Tasks" | "Documents" | "Projects";
  readonly onTabChange: (tab: "Tasks" | "Projects" | "Documents") => void;
}) {
  return (
    <Tabs
      value={tab}
      activationMode="manual"
      onValueChange={(next) => {
        if (next === "Tasks" || next === "Projects" || next === "Documents") onTabChange(next);
      }}
    >
      <TabsList aria-label={`${workspaceName} tabs`} className="h-8.5 min-w-0 gap-0.5 p-0.75">
        {(["Tasks", "Projects", "Documents"] as const).map((label) => (
          <TabsTrigger
            key={label}
            value={label}
            aria-controls="workspace-content-panel"
            className="h-7 px-3 data-[state=active]:bg-fill-segment-on data-[state=active]:font-semibold"
          >
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

export function WorkspaceOfflineStatus() {
  const ctx = useOptionalWorkspaceTasksSession();
  if (!ctx) return null;
  const { isOffline, pendingCount } = ctx;
  if (!isOffline && pendingCount <= 0) return null;

  const pendingLabel = `${String(pendingCount)} ${pendingCount === 1 ? "change" : "changes"} pending`;
  const label = isOffline
    ? pendingCount > 0
      ? `Offline \u00B7 ${pendingLabel}`
      : "Offline"
    : pendingLabel;

  return (
    <span
      role="status"
      data-slot="workspace-offline-status"
      data-state={isOffline ? "offline" : "pending"}
      className="inline-flex flex-none items-center gap-1.5 pr-2 text-label text-fg-subtle tabular-nums"
    >
      {isOffline ? (
        <CloudOff aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
      ) : (
        <CloudUpload aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
      )}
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
  const { canMutate, openNewTask, session, isFirstLoad, taskProjectFilterId } =
    useWorkspaceTasksSession();
  const { items: projects } = useWorkspaceProjects(session);
  const project = projects.find(({ id }) => id === taskProjectFilterId);
  const defaultProjectId = project && isActiveProject(project) ? project.id : undefined;
  const tasks = useWorkspaceTasks(session);
  const hasTasks = tasks.items.some((task) => task.deletedAt === null);

  // Guests never create Tasks, and the empty state carries its own centered New Task button (DeskTaskList `empty`).
  if (!canMutate || (!hasTasks && !isFirstLoad)) return null;

  return (
    <button
      type="button"
      aria-keyshortcuts="C"
      onClick={() => openNewTask(undefined, defaultProjectId)}
      className="inline-flex h-7.5 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-accent pr-3.5 pl-3 text-body font-semibold text-fg-on-accent outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      <Plus aria-hidden="true" className="size-3" strokeWidth={2} />
      <span>New Task</span>
    </button>
  );
}

type MissingTaskResolution =
  | { readonly kind: "resolving" }
  | { readonly kind: "deleted"; readonly deletedInfo: DeletedTaskInfo }
  | { readonly kind: "not-found" };

function matchLocalTask(
  tasks: readonly TaskRow[],
  selectedTaskKey: string,
  workspaceKey: string,
): TaskRow | undefined {
  const upperKey = selectedTaskKey.toUpperCase();
  const parsed = parseTaskIdentifier(selectedTaskKey);
  const matchesCurrentWorkspaceKey = parsed !== null && parsed.key === workspaceKey.toUpperCase();

  return tasks.find(
    (task) =>
      task.deletedAt === null &&
      (task.identifier?.toUpperCase() === upperKey ||
        task.id === selectedTaskKey ||
        (matchesCurrentWorkspaceKey && task.number === parsed.number)),
  );
}

export interface WorkspaceTasksCardContentProps {
  readonly selectedTaskKey?: string | undefined;
  readonly onOpenTask: (taskKey: string) => void;
  readonly onCloseTask: () => void;
  readonly onOpenProject?: ((project: WorkspaceProject) => void) | undefined;
  readonly onCanonicalizeTask?: ((workspaceId: string, taskKey: string) => void) | undefined;
}

export function WorkspaceTasksCardContent(props: WorkspaceTasksCardContentProps) {
  const ctx = useOptionalWorkspaceTasksSession();
  if (!ctx) return null;
  return <WorkspaceTasksCardLoaded {...props} />;
}

function WorkspaceTasksCardLoaded({
  selectedTaskKey,
  onOpenTask,
  onCloseTask,
  onOpenProject,
  onCanonicalizeTask,
}: WorkspaceTasksCardContentProps) {
  const {
    workspace,
    session,
    members,
    workspaceKey,
    syncStatus,
    restoreTask,
    resolveTaskIdentifier,
  } = useWorkspaceTasksSession();
  const tasks = useWorkspaceTasks(session);

  const selectedTask = selectedTaskKey
    ? matchLocalTask(tasks.items, selectedTaskKey, workspaceKey)
    : undefined;

  const [resolution, setResolution] = useState<{
    readonly key: string;
    readonly state: MissingTaskResolution;
  } | null>(null);
  const [restoring, setRestoring] = useState(false);

  const canonicalize = useEffectEvent((workspaceId: string, taskKey: string) => {
    onCanonicalizeTask?.(workspaceId, taskKey);
  });

  // Canonicalize former Workspace keys (`OLD-41` -> `PAY-41`), lowercase identifiers (`pay-41` -> `PAY-41`),
  // or newly confirmed pending UUID links.
  useEffect(() => {
    if (!selectedTaskKey || !selectedTask) return;
    const canonicalIdentifier =
      workspaceKey && selectedTask.number !== null
        ? `${workspaceKey}-${String(selectedTask.number)}`
        : selectedTask.identifier;
    if (!canonicalIdentifier) return;
    if (selectedTaskKey !== canonicalIdentifier) {
      canonicalize(workspace.id, canonicalIdentifier);
    }
  }, [selectedTaskKey, selectedTask, workspace.id, workspaceKey]);

  // Resolve missing Tasks (former Workspace keys like `OLD-41`, cross-Workspace keys, or Deleted Tasks).
  useEffect(() => {
    if (!selectedTaskKey || selectedTask) return;
    const parsed = parseTaskIdentifier(selectedTaskKey);
    const isForeignKey =
      parsed !== null && workspaceKey.length > 0 && parsed.key !== workspaceKey.toUpperCase();

    if (!tasks.isReady && !isForeignKey) return;

    let cancelled = false;

    async function resolveMissing(): Promise<void> {
      if (!selectedTaskKey) return;

      if (parsed && !isForeignKey) {
        try {
          const deletedInfo = await getDeletedTaskInfo(session, { number: parsed.number });
          if (!cancelled) {
            setResolution({
              key: selectedTaskKey,
              state: { kind: "deleted", deletedInfo },
            });
          }
          return;
        } catch {
          // Not a deleted Task in this Workspace; fall through to D1 + WorkspaceStore resolver.
        }
      }

      if (parsed) {
        try {
          const resolved = await resolveTaskIdentifier(selectedTaskKey, workspace.id);
          if (cancelled) return;
          if (resolved) {
            if (resolved.workspaceId !== workspace.id || resolved.identifier !== selectedTaskKey) {
              canonicalize(resolved.workspaceId, resolved.identifier);
            }
            if (resolved.status === "deleted" && resolved.deletedInfo) {
              setResolution({
                key: selectedTaskKey,
                state: { kind: "deleted", deletedInfo: resolved.deletedInfo },
              });
              return;
            }
            if (resolved.status === "active") {
              setResolution({ key: selectedTaskKey, state: { kind: "resolving" } });
              return;
            }
          }
        } catch {
          // Resolution failed transiently; fall through to not-found if synced.
        }
      } else {
        try {
          const deletedInfo = await getDeletedTaskInfo(session, { taskId: selectedTaskKey });
          if (!cancelled) {
            setResolution({
              key: selectedTaskKey,
              state: { kind: "deleted", deletedInfo },
            });
          }
          return;
        } catch {
          // Not a deleted Task by ID.
        }
      }

      if (!cancelled) {
        setResolution({ key: selectedTaskKey, state: { kind: "not-found" } });
      }
    }

    void resolveMissing();
    return () => {
      cancelled = true;
    };
  }, [
    resolveTaskIdentifier,
    selectedTask,
    selectedTaskKey,
    session,
    syncStatus,
    tasks.isReady,
    workspace.id,
    workspaceKey,
  ]);

  const activeResolution: MissingTaskResolution =
    selectedTaskKey && resolution?.key === selectedTaskKey
      ? resolution.state
      : { kind: "resolving" };

  async function handleRestoreDeleted(deletedInfo: DeletedTaskInfo) {
    setRestoring(true);
    try {
      const restored = await restoreTask(deletedInfo.taskId);
      if (restored) {
        setResolution(null);
      }
    } finally {
      setRestoring(false);
    }
  }

  return (
    <>
      {selectedTaskKey ? (
        selectedTask ? (
          <TaskDetailCollabShell
            task={selectedTask}
            onCloseTask={onCloseTask}
            onOpenProject={onOpenProject}
          />
        ) : activeResolution.kind === "deleted" ? (
          <TaskDeletedView
            workspaceName={workspace.name}
            deletedInfo={activeResolution.deletedInfo}
            members={members}
            onCloseTask={onCloseTask}
            restoring={restoring}
            onRestore={() => void handleRestoreDeleted(activeResolution.deletedInfo)}
          />
        ) : activeResolution.kind === "not-found" ? (
          <section
            aria-label="Task not found"
            className="flex min-h-0 flex-1 flex-col bg-surface-card"
          >
            <header className="flex h-11 flex-none items-center gap-2 pr-3 pl-4">
              <nav
                aria-label="Breadcrumb"
                className="flex items-center gap-1.5 text-body text-fg-subtle"
              >
                <button
                  type="button"
                  onClick={onCloseTask}
                  className="cursor-pointer rounded-inner border-0 bg-transparent px-1 py-0.5 text-body text-fg-muted outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
                >
                  {workspace.name}
                </button>
                <span aria-hidden="true">/</span>
                <span aria-current="page" className="text-fg-muted">
                  {selectedTaskKey}
                </span>
              </nav>
            </header>
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-10 pb-24 text-center">
              <h1 className="m-0 text-title font-semibold text-fg">Task not found</h1>
              <p className="m-0 max-w-90 text-body text-fg-muted">
                This Task does not exist in {workspace.name} or has been permanently removed.
              </p>
              <button
                type="button"
                onClick={onCloseTask}
                className="inline-flex h-8.5 cursor-pointer items-center rounded-capsule border-0 bg-fill-regular px-4 text-body font-medium text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                Back to Tasks
              </button>
            </div>
          </section>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col bg-surface-card">
            <header className="flex h-11 flex-none items-center gap-2 pr-3 pl-4">
              <nav
                aria-label="Breadcrumb"
                className="flex items-center gap-1.5 text-body text-fg-subtle"
              >
                <button
                  type="button"
                  onClick={onCloseTask}
                  className="cursor-pointer rounded-inner border-0 bg-transparent px-1 py-0.5 text-body text-fg-muted outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
                >
                  {workspace.name}
                </button>
                <span aria-hidden="true">/</span>
                <span aria-current="page" className="text-fg-muted">
                  {selectedTaskKey}
                </span>
              </nav>
            </header>
          </div>
        )
      ) : (
        <TaskListView
          onOpenTask={(task) => onOpenTask(task.identifier ?? task.id)}
          onOpenProject={onOpenProject}
        />
      )}

      <WorkspaceTaskCapture />
    </>
  );
}

export function WorkspaceTaskCapture() {
  const {
    canMutate,
    workspace,
    serviceOrigin,
    session,
    members,
    newTaskOpen,
    newTaskInitialTitle,
    newTaskInitialProjectId,
    setNewTaskOpen,
    getAuthToken,
    createTask,
    queueNewTaskCollabSync,
  } = useWorkspaceTasksSession();
  const statuses = useWorkspaceTaskStatuses(session);
  const { items } = useWorkspaceProjects(session);
  if (!canMutate) return null;
  return (
    <NewTaskDialog
      open={newTaskOpen}
      onOpenChange={setNewTaskOpen}
      workspace={workspace}
      serviceOrigin={serviceOrigin}
      statuses={statuses.items}
      members={members}
      projects={items.filter(isActiveProject)}
      getToken={getAuthToken}
      initialTitle={newTaskInitialTitle}
      initialProjectId={newTaskInitialProjectId}
      onCreate={(payload) => {
        // ADR-0060 stores client descriptions in Yjs and sends them to CollabRoom after confirmation.
        const handle = createTask({
          title: payload.title,
          statusId: payload.statusId,
          priority: payload.priority,
          ownerId: payload.ownerId,
          dueDate: payload.dueDate,
          projectId: payload.projectId,
        });
        if (payload.description.trim().length > 0) {
          void queueNewTaskCollabSync(handle.id, payload.description, handle.confirmed);
        }
      }}
    />
  );
}
