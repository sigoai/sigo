import {
  createTaskOptimistically,
  deleteTaskOptimistically,
  resolveTaskByIdentifier,
  restoreTaskOptimistically,
  updateTaskOptimistically,
  type CreateTaskOptimisticallyHandle,
  type CreateTaskOptimisticallyInput,
  type UpdateTaskOptimisticallyInput,
} from "@sigo/tasks/client";
import type { ResolvedTask, TaskRow } from "@sigo/tasks/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import type { RefObject } from "react";

import type { TaskUndoEntry } from "./task-undo-stack.ts";
import {
  createSyncTokenProvider,
  buildRevertPatch,
  formatTaskRef,
} from "./workspace-tasks-sync-helpers.ts";

interface UseWorkspaceTaskActionsOptions {
  readonly session: WorkspaceSyncSession | null;
  readonly workspaceKey: string;
  readonly canMutate: boolean;
  readonly currentAccountId: string | null;
  readonly service: URL | undefined;
  readonly bridge: import("../desktop/desktop-workbench.ts").DesktopWorkbench | undefined;
  readonly resolveTaskIdentifierOverride:
    | ((identifier: string, workspaceId?: string) => Promise<ResolvedTask | null>)
    | undefined;
  readonly undoStackRef: RefObject<
    ReturnType<typeof import("./task-undo-stack.ts").createTaskUndoStack>
  >;
  readonly showToast: (notice: {
    readonly kind: "undo" | "rejected" | "info";
    readonly message: string;
    readonly undoable: boolean;
  }) => void;
  readonly dismissToast: () => void;
}

export function useWorkspaceTaskActions({
  session,
  workspaceKey,
  canMutate,
  currentAccountId,
  service,
  bridge,
  resolveTaskIdentifierOverride,
  undoStackRef,
  showToast,
  dismissToast,
}: UseWorkspaceTaskActionsOptions) {
  function createTask(input: CreateTaskOptimisticallyInput): CreateTaskOptimisticallyHandle {
    if (!session) {
      throw new Error("Workspace sync session is not ready.");
    }
    const handle = createTaskOptimistically(session, {
      ...input,
      ...(currentAccountId !== null && { actorAccountId: currentAccountId }),
    });
    // Rejection is reported through `onMutationRejected` -> non-blocking toast; prevent unhandled promise rejection.
    void handle.confirmed.catch(() => undefined);
    return handle;
  }

  function updateTask(
    task: TaskRow,
    patch: Omit<UpdateTaskOptimisticallyInput, "id">,
    toastMessage: string,
  ): void {
    if (!session) return;
    const revertPatch = buildRevertPatch(task, patch);
    const handle = updateTaskOptimistically(session, {
      id: task.id,
      ...patch,
    });
    void handle.confirmed.catch(() => undefined);
    const entry: TaskUndoEntry = {
      kind: "update",
      taskId: task.id,
      label: toastMessage,
      revertPatch,
    };
    undoStackRef.current.push(entry);
    showToast({
      kind: "undo",
      message: toastMessage,
      undoable: true,
    });
  }

  function deleteTask(task: TaskRow): void {
    if (!session) return;
    const ref = formatTaskRef(task, workspaceKey);
    const message = `${ref} deleted`;
    void deleteTaskOptimistically(session, { id: task.id }).catch(() => undefined);
    undoStackRef.current.push({
      kind: "delete",
      taskId: task.id,
      label: message,
      deletedTask: task,
    });
    showToast({
      kind: "undo",
      message,
      undoable: true,
    });
  }

  async function restoreTask(taskId: string, optimisticTask?: TaskRow): Promise<TaskRow | null> {
    if (!session) return null;
    try {
      return await restoreTaskOptimistically(session, {
        id: taskId,
        ...(optimisticTask !== undefined && { optimisticTask }),
      });
    } catch {
      return null;
    }
  }

  async function resolveTaskIdentifier(
    identifier: string,
    preferredWorkspaceId?: string,
  ): Promise<ResolvedTask | null> {
    if (resolveTaskIdentifierOverride) {
      return resolveTaskIdentifierOverride(identifier, preferredWorkspaceId);
    }
    if (!service) return null;
    return resolveTaskByIdentifier({
      serviceOrigin: service.origin,
      getToken: createSyncTokenProvider(service, bridge),
      identifier,
      ...(preferredWorkspaceId !== undefined && { workspaceId: preferredWorkspaceId }),
    });
  }

  function showInfoToast(message: string): void {
    showToast({
      kind: "info",
      message,
      undoable: false,
    });
  }

  function recordWorkspaceUndo(mutationId: string, label: string, undo: () => void): void {
    undoStackRef.current.push({ kind: "workspace", mutationId, label, undo });
    showToast({ kind: "undo", message: label, undoable: true });
  }

  function undoLast(): void {
    if (!canMutate || !session) return;
    const entry = undoStackRef.current.pop();
    if (!entry) return;
    dismissToast();
    if (entry.kind === "workspace") {
      entry.undo();
      return;
    }
    if (entry.kind === "update") {
      void updateTaskOptimistically(session, entry.revertPatch).confirmed.catch(() => undefined);
      return;
    }
    void restoreTaskOptimistically(session, {
      id: entry.taskId,
      optimisticTask: entry.deletedTask,
    }).catch(() => undefined);
  }

  return {
    createTask,
    updateTask,
    deleteTask,
    restoreTask,
    resolveTaskIdentifier,
    showInfoToast,
    recordWorkspaceUndo,
    undoLast,
  };
}
