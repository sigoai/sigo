import {
  planManualOrderEdge,
  type ManualOrderEdge,
  type TaskRow,
  type ManualPosition,
} from "@sigo/tasks/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";

import { moveWorkspaceBoardTasks } from "./task-board-move-actions.ts";
import type { VirtualListItem } from "./task-list-items.ts";
import type { WorkspaceTasksContextValue } from "./workspace-tasks-sync-helpers.ts";

export type MoveTaskToEdge = (
  group: readonly TaskRow[],
  taskId: string,
  edge: ManualOrderEdge,
  selectionGroups?: readonly { tasks: readonly TaskRow[]; ids: ReadonlySet<string> }[],
) => void;

export function taskManualOrderActions({
  session,
  enabled,
  selectedIds,
  flatItems,
  recordUndo,
}: {
  readonly session: WorkspaceSyncSession;
  readonly enabled: boolean;
  readonly selectedIds: ReadonlySet<string>;
  readonly flatItems: readonly VirtualListItem[];
  readonly recordUndo: WorkspaceTasksContextValue["recordWorkspaceUndo"];
}) {
  function moveListSelection(id: string, edge: ManualOrderEdge, occurrence?: string) {
    if (!enabled) return;
    const groups: TaskRow[][] = [];
    let activeGroup: TaskRow[] | undefined;
    let current: TaskRow[] = [];
    for (const item of flatItems) {
      if (item.kind !== "task") {
        current = [];
        groups.push(current);
      } else if (item.depth === 0) {
        current.push(item.task);
        if (
          item.task.id === id &&
          (occurrence === undefined || (item.occurrence ?? id) === occurrence)
        )
          activeGroup = current;
      }
    }
    const selected = selectedIds.size ? selectedIds : new Set([id]);
    const eligible = new Set(groups.flatMap((group) => group.map((task) => task.id)));
    if ([...selected].some((taskId) => !eligible.has(taskId))) return;
    moveWorkspaceTasksToEdge(
      session,
      selectedIds.size ? groups : activeGroup ? [activeGroup] : [],
      selected,
      edge,
      recordUndo,
    );
  }
  const moveToEdge: MoveTaskToEdge = (group, taskId, edge, selectionGroups) => {
    if (selectionGroups) {
      const positions = selectionGroups.flatMap(({ tasks, ids }) =>
        planManualOrderEdge(tasks, ids, edge),
      );
      if (positions.length && positions.length <= 500)
        moveWorkspaceBoardTasks(
          session,
          positions,
          recordUndo,
          (positions.length === 1 ? "Task" : String(positions.length) + " Tasks") +
            " moved to " +
            edge,
        );
      return;
    }
    const ids = selectedIds.has(taskId) ? selectedIds : new Set([taskId]);
    moveWorkspaceTasksToEdge(session, [group], ids, edge, recordUndo);
  };
  function handleShortcut(event: KeyboardEvent, id: string | null, occurrence?: string) {
    if (
      !enabled ||
      !id ||
      !event.altKey ||
      !event.shiftKey ||
      event.metaKey ||
      event.ctrlKey ||
      (event.key !== "ArrowUp" && event.key !== "ArrowDown")
    )
      return false;
    moveListSelection(id, event.key === "ArrowUp" ? "top" : "bottom", occurrence);
    return true;
  }
  return {
    moveToEdge: enabled ? moveToEdge : undefined,
    moveListSelection: enabled ? moveListSelection : undefined,
    handleShortcut,
  };
}

export function moveWorkspaceTasksToEdge(
  session: WorkspaceSyncSession,
  groups: readonly (readonly TaskRow[])[],
  ids: ReadonlySet<string>,
  edge: ManualOrderEdge,
  recordUndo: WorkspaceTasksContextValue["recordWorkspaceUndo"],
) {
  const positionsById = new Map<string, ManualPosition>();
  for (const group of groups) {
    for (const position of planManualOrderEdge(group, ids, edge)) {
      if (!positionsById.has(position.id)) positionsById.set(position.id, position);
    }
  }
  const positions = [...positionsById.values()];
  if (!positions.length || ids.size > 500) return;
  const label = positions.length === 1 ? "Task" : `${positions.length} Tasks`;
  moveWorkspaceBoardTasks(session, positions, recordUndo, `${label} moved to ${edge}`);
}
