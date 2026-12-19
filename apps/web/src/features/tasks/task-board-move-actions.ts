import { runCommand } from "@sigo/commands";
import { inverseTaskBoardPositions, moveTaskBoardOptimistically } from "@sigo/tasks/client";
import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import type { TaskBoardPosition, TaskBoardMoveResult } from "@sigo/tasks/contract";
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
  const previous = inverseTaskBoardPositions(session, positions);
  if (previous.length !== positions.length) return;
  runCommand(WORKBENCH_COMMANDS, "move-board-tasks", {
    platform: isAppleTaskKeyboard ? "macos" : "linux",
    handler: () => undefined,
    localComputer: false,
    botsHidden: false,
    moveBoardTasks: () => {
      const move = moveTaskBoardOptimistically(session, { positions: [...positions] });
      let acknowledged: TaskBoardMoveResult | undefined;
      recordUndo(
        move.mutationId,
        message ?? (positions.length === 1 ? "Task moved" : `${positions.length} Tasks moved`),
        () => {
          void moveTaskBoardOptimistically(
            session,
            { undoOperationId: move.mutationId },
            previous.map((position) => {
              if (position.manualOrderKey === undefined || !acknowledged) return position;
              const acknowledgedTask = acknowledged.tasks.find(({ id }) => id === position.id);
              const current = session.getCollection(tasksCollectionDescriptor).get(position.id);
              const previousKey = acknowledged.previousPositions?.find(
                ({ id }) => id === position.id,
              )?.manualOrderKey;
              const { manualOrderKey: _key, ...properties } = position;
              // A later rebalance can also change the acknowledged coordinates. Wait for the server in that case.
              return current?.manualOrderKey === acknowledgedTask?.manualOrderKey &&
                previousKey !== undefined
                ? Object.assign(properties, { manualOrderKey: previousKey })
                : properties;
            }),
          ).confirmed.catch(() => undefined);
        },
      );
      void move.confirmed
        .then((result) => {
          acknowledged = result;
        })
        .catch(() => undefined);
    },
  });
}
