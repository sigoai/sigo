import {
  changeTaskRelationsOptimistically,
  createTaskOptimistically,
  createTasksOptimistically,
  undoCreatedTasks,
  undoTaskRelationChange,
  deleteTaskOptimistically,
  resolveTaskByIdentifier,
  restoreTaskOptimistically,
  selectTaskSubtree,
  tasksCollectionDescriptor,
  updateTaskOptimistically,
  type CreateTaskOptimisticallyHandle,
  type CreateTaskOptimisticallyInput,
  type CreateTasksOptimisticallyInput,
  type CreateTasksOptimisticallyHandle,
  type UpdateTaskOptimisticallyInput,
} from "@sigo/tasks/client";
import type {
  MoveTaskPositionInput,
  ResolvedTask,
  TaskRelation,
  TaskRow,
} from "@sigo/tasks/contract";
import { uuidv7 } from "@sigo/workspaces/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import type { RefObject } from "react";

import { closeTaskWithUndo } from "./task-disposition-action.ts";
import { moveWorkspaceTask } from "./task-move-actions.ts";
import type { TaskUndoEntry } from "./task-undo-stack.ts";
import {
  createSyncTokenProvider,
  buildRevertPatch,
  formatTaskRef,
  type TaskToastNotice,
} from "./workspace-tasks-sync-helpers.ts";

interface UseWorkspaceTaskActionsOptions {
  readonly session: WorkspaceSyncSession | null;
  readonly workspaceKey: string;
  readonly canMutate: boolean;
  /** Guests undo too: they comment and resolve threads. */
  readonly canUndo: boolean;
  readonly currentAccountId: string | null;
  readonly service: URL | undefined;
  readonly desktopHost?: import("../desktop-host/desktop-host.ts").DesktopHost | undefined;
  readonly resolveTaskIdentifierOverride:
    | ((identifier: string, workspaceId?: string) => Promise<ResolvedTask | null>)
    | undefined;
  readonly undoStackRef: RefObject<
    ReturnType<typeof import("./task-undo-stack.ts").createTaskUndoStack>
  >;
  readonly showToast: (notice: Omit<TaskToastNotice, "id">) => () => void;
  readonly dismissToast: () => void;
}

export function useWorkspaceTaskActions({
  session,
  workspaceKey,
  canMutate,
  canUndo,
  currentAccountId,
  service,
  desktopHost,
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

  function createTaskBatch(input: CreateTasksOptimisticallyInput): CreateTasksOptimisticallyHandle {
    if (!session) {
      throw new Error("Workspace sync session is not ready.");
    }
    const handle = createTasksOptimistically(session, {
      ...input,
      ...(currentAccountId !== null && { actorAccountId: currentAccountId }),
    });
    const count = handle.ids.length;
    recordWorkspaceUndo(
      handle.mutationId,
      `${count} sub-task${count === 1 ? "" : "s"} created`,
      () => {
        void undoCreatedTasks(session, { undoOperationId: handle.mutationId }).catch(
          () => undefined,
        );
      },
    );
    void handle.confirmed.catch(() => undefined);
    return handle;
  }

  function updateTask(
    task: TaskRow,
    patch: Omit<UpdateTaskOptimisticallyInput, "id">,
    toastMessage: string,
  ): void {
    if (!canMutate || !session) return;
    if (
      patch.statusId !== undefined &&
      Object.keys(patch).length === 1 &&
      closeTaskWithUndo({
        session,
        task,
        statusId: patch.statusId,
        workspaceKey,
        toastMessage,
        stack: undoStackRef.current,
        showToast,
      })
    ) {
      return;
    }
    const revertPatch = buildRevertPatch(task, patch);
    const handle = updateTaskOptimistically(session, {
      id: task.id,
      ...patch,
    });
    void handle.confirmed.catch(() => undefined);
    if (task.work && patch.assignee !== undefined) {
      showInfoToast(toastMessage);
      return;
    }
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
    if (!canMutate || !session) return;
    const mutationId = uuidv7();
    const ref = formatTaskRef(task, workspaceKey);
    const rows = selectTaskSubtree(session.getCollection(tasksCollectionDescriptor).list(), task);
    const subTaskCount = rows.length - 1;
    const message = (count: number) =>
      count === 0
        ? `${ref} deleted`
        : `${ref} and ${count} sub-task${count === 1 ? "" : "s"} deleted`;
    let optimisticTasks = rows;
    const confirmed = deleteTaskOptimistically(session, { id: task.id, subtree: true, mutationId });

    recordWorkspaceUndo(mutationId, message(subTaskCount), () => {
      void restoreTaskOptimistically(session, {
        id: task.id,
        expectedDeleteMutationId: mutationId,
        optimisticTasks,
      }).catch(() => undefined);
    });
    void confirmed
      .then(({ deletedTaskIds }) => {
        if (!deletedTaskIds) return;
        const confirmedIds = new Set(deletedTaskIds);
        optimisticTasks = rows.filter(({ id }) => confirmedIds.has(id));
        const latest = undoStackRef.current.peek();
        if (
          latest?.kind === "workspace" &&
          latest.mutationId === mutationId &&
          subTaskCount !== deletedTaskIds.length - 1
        ) {
          showToast({ kind: "undo", message: message(deletedTaskIds.length - 1), undoable: true });
        }
      })
      .catch(() => undefined);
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
      getToken: createSyncTokenProvider(service, desktopHost),
      identifier,
      ...(preferredWorkspaceId !== undefined && { workspaceId: preferredWorkspaceId }),
    });
  }

  function showInfoToast(message: string, detail?: string): void {
    showToast({
      kind: "info",
      message,
      detail,
      undoable: false,
    });
  }

  function recordWorkspaceUndo(
    mutationId: string,
    label: string,
    undo: () => void,
    detail?: string,
  ): () => void {
    undoStackRef.current.push({ kind: "workspace", mutationId, label, undo });
    const dismiss = showToast({ kind: "undo", message: label, detail, undoable: true });
    return () => {
      undoStackRef.current.remove(mutationId);
      dismiss();
    };
  }

  function changeTaskRelations(
    change: { readonly add?: readonly TaskRelation[]; readonly remove?: readonly TaskRelation[] },
    message: string,
  ): void {
    if (!canMutate || !session) return;
    const { mutationId, confirmed } = changeTaskRelationsOptimistically(session, {
      ...change,
      actorAccountId: currentAccountId ?? undefined,
    });
    const withdraw = recordWorkspaceUndo(mutationId, message, () => {
      void undoTaskRelationChange(session, mutationId).confirmed.catch(() => undefined);
    });
    // The Service refused it and says why in its own notice, so there is nothing to undo.
    void confirmed.catch(withdraw);
  }

  function undoLast(): void {
    if (!canUndo || !session) return;
    const entry = undoStackRef.current.pop();
    if (!entry) return;
    dismissToast();
    if (entry.kind === "workspace") {
      entry.undo();
      return;
    }
    void updateTaskOptimistically(session, entry.revertPatch).confirmed.catch(() => undefined);
  }

  return {
    createTask,
    createTaskBatch,
    updateTask,
    deleteTask,
    restoreTask,
    resolveTaskIdentifier,
    showInfoToast,
    recordWorkspaceUndo,
    changeTaskRelations,
    moveTask: (move: MoveTaskPositionInput) => {
      if (session && canMutate) moveWorkspaceTask(session, workspaceKey, move, recordWorkspaceUndo);
    },
    undoLast,
  };
}
