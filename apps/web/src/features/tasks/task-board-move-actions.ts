import { runCommand } from "@sigo/commands";
import { moveTaskBoardOptimistically, tasksCollectionDescriptor } from "@sigo/tasks/client";
import type { TaskBoardPosition } from "@sigo/tasks/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";

import { WORKBENCH_COMMANDS } from "../workbench/workbench-commands.ts";
import { isAppleTaskKeyboard } from "./task-undo-stack.ts";
import type { WorkspaceTasksContextValue } from "./workspace-tasks-sync-helpers.ts";

export function moveWorkspaceBoardTasks(
  session: WorkspaceSyncSession,
  positions: readonly TaskBoardPosition[],
  recordUndo: WorkspaceTasksContextValue["recordWorkspaceUndo"],
  message?: string,
) {
  if (!positions.length) return;
  const collection = session.getCollection(tasksCollectionDescriptor);
  const previous = positions.flatMap(({ id, manualOrderKey, statusId }) => {
    const task = collection.get(id);
    return task
      ? [
          {
            id,
            ...(manualOrderKey !== undefined && { manualOrderKey: task.manualOrderKey }),
            ...(statusId !== undefined && { statusId: task.statusId }),
          },
        ]
      : [];
  });
  if (previous.length !== positions.length) return;
  runCommand(WORKBENCH_COMMANDS, "move-board-tasks", {
    platform: isAppleTaskKeyboard ? "macos" : "linux",
    handler: () => undefined,
    localComputer: false,
    botsHidden: false,
    moveBoardTasks: () => {
      const move = moveTaskBoardOptimistically(session, { positions: [...positions] });
      recordUndo(
        move.mutationId,
        message ?? (positions.length === 1 ? "Task moved" : `${positions.length} Tasks moved`),
        () => {
          void moveTaskBoardOptimistically(
            session,
            { undoOperationId: move.mutationId },
            previous,
          ).confirmed.catch(() => undefined);
        },
      );
      void move.confirmed.catch(() => undefined);
    },
  });
}
