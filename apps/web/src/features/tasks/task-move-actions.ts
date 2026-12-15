import { moveTasksOptimistically, tasksCollectionDescriptor } from "@sigo/tasks/client";
import {
  indexLiveTaskChildren,
  type MoveTaskPositionInput,
  type TaskRow,
} from "@sigo/tasks/contract";
import { projectsCollectionDescriptor } from "@sigo/workspaces/client";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";

import { taskSubtreeIds } from "./task-detail-tree.ts";
import { formatTaskRef, type WorkspaceTasksContextValue } from "./workspace-tasks-sync-helpers.ts";

export function moveWorkspaceTask(
  session: WorkspaceSyncSession,
  workspaceKey: string,
  input: MoveTaskPositionInput,
  recordUndo: WorkspaceTasksContextValue["recordWorkspaceUndo"],
): void {
  const rows = session.getCollection(tasksCollectionDescriptor).list();
  const taskId = input.ids[0];
  const source = rows.find((row) => row.id === taskId && row.deletedAt === null);
  if (!source) return;
  const parent = rows.find((row) => row.id === input.parentTaskId && row.deletedAt === null);
  if (input.parentTaskId !== null && !parent) return;

  const notice = formatMoveNotice(session, workspaceKey, source, parent, rows);
  const move = moveTasksOptimistically(session, input);
  recordUndo(
    move.mutationId,
    notice.message,
    () => {
      void moveTasksOptimistically(session, { undoOperationId: move.mutationId }).confirmed.catch(
        () => undefined,
      );
    },
    notice.detail,
  );
  void move.confirmed.catch(() => undefined);
}

function formatMoveNotice(
  session: WorkspaceSyncSession,
  workspaceKey: string,
  task: TaskRow,
  parent: TaskRow | undefined,
  rows: readonly TaskRow[],
): { message: string; detail?: string } {
  const ref = formatTaskRef(task, workspaceKey);
  if (parent?.id === task.parentTaskId) return { message: `${ref} reordered` };
  if (!parent) return { message: `${ref} is now a top-level Task` };
  const message = `${ref} is now a sub-task of ${formatTaskRef(parent, workspaceKey)}`;
  if (task.projectId === parent.projectId) return { message };

  const project = session.getCollection(projectsCollectionDescriptor).get(parent.projectId ?? "");
  const target = project ? `to ${project.name}` : "to no Project";
  const count = taskSubtreeIds(task.id, indexLiveTaskChildren(rows)).size - 1;
  const moved = count > 0 ? `${ref} and ${count} sub-task${count === 1 ? "" : "s"}` : ref;
  return { message: `${moved} moved ${target}`, detail: `${message}.` };
}
