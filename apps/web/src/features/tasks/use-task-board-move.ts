import { assigneeAccountId, type TaskBoardPosition, type TaskRow } from "@sigo/tasks/contract";

import { moveWorkspaceBoardTasks } from "./task-board-move-actions.ts";
import { useTaskWorkConfirmation } from "./task-work-confirmation.tsx";
import type { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

/** Moves Tasks, and asks first when the new assignee would take over work that runs. */
export function useTaskBoardMove(
  {
    session,
    members,
    recordWorkspaceUndo,
  }: Pick<
    ReturnType<typeof useWorkspaceTasksSession>,
    "session" | "members" | "recordWorkspaceUndo"
  >,
  tasksById: ReadonlyMap<string, TaskRow>,
) {
  const confirmation = useTaskWorkConfirmation(members, (id) => tasksById.get(id));
  const onBoardMove = (positions: readonly TaskBoardPosition[], message?: string) => {
    const changes = positions.filter((position) => position.assignee !== undefined);
    const assignee = changes[0]?.assignee;
    const tasks: TaskRow[] = [];
    for (const { id } of changes) {
      const task = tasksById.get(id);
      if (task) tasks.push(task);
    }
    function move() {
      moveWorkspaceBoardTasks(session, positions, recordWorkspaceUndo, message);
    }
    if (assignee !== undefined) confirmation.request(tasks, assigneeAccountId(assignee), move);
    else move();
  };
  return { dialog: confirmation.dialog, onBoardMove };
}
