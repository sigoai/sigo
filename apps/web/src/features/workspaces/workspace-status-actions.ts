import {
  createTaskStatusOptimistically,
  deleteTaskStatusOptimistically,
  moveTaskStatusOptimistically,
  moveTaskStatusRoleOptimistically,
  taskStatusesCollectionDescriptor,
  undoTaskStatusDeleteOptimistically,
  undoTaskStatusOptimistically,
  undoTaskStatusRoleMoveOptimistically,
  updateTaskStatusOptimistically,
} from "@sigo/tasks/client";
import {
  TASK_CATEGORY_LABELS,
  TASK_STATUS_ROLE_LABELS,
  findTaskStatusByRole,
  isStatusCategoryClosed,
  leastUsedTaskStatusColor,
  sortTaskStatusRoles,
  type TaskStatusCategory,
  type TaskStatusColor,
  type TaskStatusRole,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";
import { WorkspaceSyncMutationRejectedError } from "@sigo/workspaces/headless";
import { useState, type DragEvent } from "react";

import { labelColorName } from "./workspace-label-editor.tsx";
import type { StatusFields } from "./workspace-status-editor.tsx";
import type { WorkspaceStatusNotice } from "./workspace-status-notice.tsx";

export function statusRolesText(status: TaskStatusRow): string {
  return sortTaskStatusRoles(status.roles)
    .map((role) => TASK_STATUS_ROLE_LABELS[role])
    .join(", ");
}

export function compareCategoryRows(a: TaskStatusRow, b: TaskStatusRow): number {
  return a.position - b.position || a.id.localeCompare(b.id);
}

function rejectionMessage(error: unknown): string {
  return error instanceof WorkspaceSyncMutationRejectedError
    ? error.rejection.reason
    : "Could not save the status.";
}

export type StatusEditorState =
  | {
      readonly mode: "create";
      readonly category: TaskStatusCategory;
      readonly initial: StatusFields;
      readonly focusDescription: boolean;
    }
  | {
      readonly mode: "edit";
      readonly category: TaskStatusCategory;
      readonly status: TaskStatusRow;
      readonly initial: StatusFields;
      readonly focusDescription: boolean;
    };

export function useWorkspaceStatusActions({
  session,
  currentAccountId,
  rawStatuses,
  canonical,
  categoryRows,
}: {
  readonly session: WorkspaceSyncSession;
  readonly currentAccountId: string | null | undefined;
  readonly rawStatuses: readonly TaskStatusRow[];
  readonly canonical: readonly TaskStatusRow[];
  readonly categoryRows: (category: TaskStatusCategory) => TaskStatusRow[];
}) {
  const [editor, setEditor] = useState<StatusEditorState | null>(null);
  const [colorOpenId, setColorOpenId] = useState<string | null>(null);
  const [deleteOpenId, setDeleteOpenId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [notice, setNotice] = useState<WorkspaceStatusNotice>();
  const actor = currentAccountId ?? null;

  interface UndoPreview {
    readonly restore?: readonly TaskStatusRow[] | undefined;
    readonly remove?: readonly string[] | undefined;
    readonly restoreStatus?: TaskStatusRow | undefined;
    readonly restoreTarget?: TaskStatusRow | undefined;
  }

  function reportUndoFailure(error: unknown) {
    setNotice({ title: "Could not undo", detail: rejectionMessage(error) });
  }

  function runUndo(
    operationId: string,
    preview: UndoPreview,
    kind: "status" | "role" | "delete" = "status",
  ) {
    setNotice(undefined);
    const undo =
      kind === "delete"
        ? undoTaskStatusDeleteOptimistically(session, {
            operationId,
            ...(preview.restoreStatus && { restore: preview.restoreStatus }),
            ...(preview.restoreTarget && { restoreTarget: preview.restoreTarget }),
          })
        : kind === "role"
          ? undoTaskStatusRoleMoveOptimistically(session, {
              operationId,
              ...(preview.restore && { restore: preview.restore }),
            })
          : undoTaskStatusOptimistically(session, {
              operationId,
              ...(preview.restore && { restore: preview.restore }),
              ...(preview.remove && { remove: preview.remove }),
            });
    void undo.catch(reportUndoFailure);
  }

  function announce(
    title: string,
    detail: string | undefined,
    operationId: string,
    preview: UndoPreview,
    confirmed: Promise<unknown>,
    kind: "status" | "role" | "delete" = "status",
  ) {
    setNotice({
      title,
      ...(detail && { detail }),
      operationId,
      undo: () => runUndo(operationId, preview, kind),
    });
    void confirmed.catch((error: unknown) => {
      setNotice((current) =>
        current?.operationId === operationId ? { title: rejectionMessage(error) } : current,
      );
    });
  }

  function startCreate(category: TaskStatusCategory, atCapacity: boolean) {
    if (atCapacity) return;
    setColorOpenId(null);
    setDeleteOpenId(null);
    setNotice(undefined);
    setEditor({
      mode: "create",
      category,
      initial: { name: "", description: "", color: leastUsedTaskStatusColor(rawStatuses) },
      focusDescription: false,
    });
  }

  function startEdit(status: TaskStatusRow, focusDescription: boolean) {
    setColorOpenId(null);
    setDeleteOpenId(null);
    setEditor({
      mode: "edit",
      category: status.category,
      status,
      initial: {
        name: status.name,
        description: status.description,
        color: status.color,
      },
      focusDescription,
    });
  }

  function saveEditor(fields: StatusFields) {
    if (!editor) return;
    const activeEditor = editor;
    setEditor(null);
    setNotice(undefined);
    if (activeEditor.mode === "create") {
      const { category } = activeEditor;
      const rows = categoryRows(category);
      const position =
        rows.length === 0 ? 0 : Math.max(...rows.map(({ position: value }) => value)) + 1;
      const id = uuidv7();
      const handle = createTaskStatusOptimistically(session, {
        id,
        name: fields.name,
        description: fields.description,
        color: fields.color,
        category,
        position,
        ...(actor !== null && { actorAccountId: actor }),
      });
      announce(
        `${fields.name} added`,
        `In ${TASK_CATEGORY_LABELS[category]}, so Tasks in it are ${isStatusCategoryClosed(category) ? "closed" : "open"}.`,
        handle.mutationId,
        { remove: [id] },
        handle.confirmed,
      );
      return;
    }
    const { status, initial } = activeEditor;
    const before = session.getCollection(taskStatusesCollectionDescriptor).get(status.id);
    const nameChanged = fields.name !== initial.name;
    const descriptionChanged = fields.description !== initial.description;
    const colorChanged = fields.color !== initial.color;
    if (!nameChanged && !descriptionChanged && !colorChanged) return;
    const handle = updateTaskStatusOptimistically(
      session,
      {
        id: status.id,
        ...(nameChanged && { name: fields.name }),
        ...(descriptionChanged && { description: fields.description }),
        ...(colorChanged && { color: fields.color }),
      },
      actor,
    );
    const title = nameChanged
      ? `${initial.name} renamed to ${fields.name}`
      : descriptionChanged && !colorChanged
        ? `${initial.name} description updated`
        : colorChanged && !descriptionChanged
          ? `${initial.name} color changed to ${labelColorName(fields.color)}`
          : `${initial.name} updated`;
    announce(
      title,
      undefined,
      handle.mutationId,
      before ? { restore: [before] } : {},
      handle.confirmed,
    );
  }

  function changeColor(status: TaskStatusRow, color: TaskStatusColor) {
    if (status.color === color) return;
    setDeleteOpenId(null);
    setNotice(undefined);
    const before = session.getCollection(taskStatusesCollectionDescriptor).get(status.id);
    const handle = updateTaskStatusOptimistically(session, { id: status.id, color }, actor);
    announce(
      `${status.name} color changed to ${labelColorName(color)}`,
      undefined,
      handle.mutationId,
      before ? { restore: [before] } : {},
      handle.confirmed,
    );
  }

  function moveRole(role: TaskStatusRole, target: TaskStatusRow) {
    setDeleteOpenId(null);
    const holder = findTaskStatusByRole(
      session.getCollection(taskStatusesCollectionDescriptor).list(),
      role,
    );
    if (holder?.id === target.id) return;
    setNotice(undefined);
    const handle = moveTaskStatusRoleOptimistically(session, { role, statusId: target.id }, actor);
    const label = TASK_STATUS_ROLE_LABELS[role];
    const title =
      role === "new_task"
        ? `${label} now start in ${target.name}`
        : `${label} now go to ${target.name}`;
    announce(
      title,
      undefined,
      handle.mutationId,
      handle.before.length > 0 ? { restore: handle.before } : {},
      handle.confirmed,
      "role",
    );
  }

  function moveStatus(status: TaskStatusRow, targetIndex: number, title: string) {
    const rows = categoryRows(status.category);
    const currentIndex = rows.findIndex((row) => row.id === status.id);
    const target = Math.max(0, Math.min(targetIndex, rows.length - 1));
    if (currentIndex < 0 || target === currentIndex) return;
    setNotice(undefined);
    setColorOpenId(null);
    setDeleteOpenId(null);
    const handle = moveTaskStatusOptimistically(
      session,
      { id: status.id, position: target },
      actor,
    );
    announce(title, undefined, handle.mutationId, { restore: handle.before }, handle.confirmed);
  }

  function openDelete(status: TaskStatusRow) {
    setEditor(null);
    setColorOpenId(null);
    setNotice(undefined);
    setDeleteOpenId(status.id);
  }

  function closeDelete() {
    setDeleteOpenId(null);
  }

  function deleteStatusDirect(status: TaskStatusRow) {
    setDeleteOpenId(null);
    setEditor(null);
    setColorOpenId(null);
    setNotice(undefined);
    const handle = deleteTaskStatusOptimistically(session, {
      id: status.id,
      ...(actor !== null && { actorAccountId: actor }),
    });
    announce(
      `${status.name} deleted`,
      undefined,
      handle.mutationId,
      {
        ...(handle.before && { restoreStatus: handle.before }),
        ...(handle.beforeTarget && { restoreTarget: handle.beforeTarget }),
      },
      handle.confirmed,
      "delete",
    );
  }

  function deleteStatusInto(status: TaskStatusRow, target: TaskStatusRow, taskCount: number) {
    setDeleteOpenId(null);
    setEditor(null);
    setColorOpenId(null);
    setNotice(undefined);
    const handle = deleteTaskStatusOptimistically(session, {
      id: status.id,
      targetId: target.id,
      ...(actor !== null && { actorAccountId: actor }),
    });
    const detail =
      taskCount > 0
        ? `${String(taskCount)} ${taskCount === 1 ? "Task" : "Tasks"} now ${taskCount === 1 ? "shows" : "show"} ${target.name}.`
        : undefined;
    announce(
      `${status.name} deleted`,
      detail,
      handle.mutationId,
      {
        ...(handle.before && { restoreStatus: handle.before }),
        ...(handle.beforeTarget && { restoreTarget: handle.beforeTarget }),
      },
      handle.confirmed,
      "delete",
    );
  }

  function handleDragStart(status: TaskStatusRow, event: DragEvent<HTMLElement>) {
    setDraggingId(status.id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", status.id);
  }

  function handleDragOver(target: TaskStatusRow, event: DragEvent<HTMLElement>) {
    if (!draggingId) return;
    const source = canonical.find((status) => status.id === draggingId);
    if (!source || source.id === target.id || source.category !== target.category) {
      if (dropTargetId === target.id) setDropTargetId(null);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (dropTargetId !== target.id) setDropTargetId(target.id);
  }

  function handleDrop(target: TaskStatusRow, event: DragEvent<HTMLElement>) {
    const source = canonical.find((status) => status.id === draggingId);
    setDraggingId(null);
    setDropTargetId(null);
    if (!source || source.id === target.id || source.category !== target.category) return;
    event.preventDefault();
    const rows = categoryRows(source.category);
    const targetIndex = rows.findIndex((status) => status.id === target.id);
    moveStatus(source, targetIndex, `${source.name} moved`);
  }

  function handleDragEnd() {
    setDraggingId(null);
    setDropTargetId(null);
  }

  return {
    editor,
    cancelEditor: () => setEditor(null),
    colorOpenId,
    setColorOpenId,
    deleteOpenId,
    openDelete,
    closeDelete,
    deleteStatusDirect,
    deleteStatusInto,
    draggingId,
    dropTargetId,
    notice,
    dismissNotice: () => setNotice(undefined),
    undoNotice: () => notice?.undo?.(),
    startCreate,
    startEdit,
    saveEditor,
    changeColor,
    moveStatus,
    moveRole,
    handleDragStart,
    handleDragOver,
    handleDrop,
    handleDragEnd,
  };
}
