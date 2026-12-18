import {
  CREATE_MANY_TASKS_MUTATION,
  CREATE_TASK_MUTATION,
  UNDO_TASK_BULK_MUTATION,
  UNDO_TASK_DISPOSITION_MUTATION,
  UPDATE_MANY_TASKS_MUTATION,
  UPDATE_TASK_MUTATION,
  taskStatusMoveNoticeSchema,
} from "@sigo/tasks/contract";
import { z } from "zod";

import type { TaskToastNotice } from "./workspace-tasks-sync-helpers.ts";

const resultWithStatusMovesSchema = z.object({
  statusMoves: z.array(taskStatusMoveNoticeSchema).optional(),
});
const createManyResultSchema = z.object({
  tasks: z.array(resultWithStatusMovesSchema),
});

function statusMovesFromResult(type: string, result: unknown) {
  if (type === CREATE_MANY_TASKS_MUTATION) {
    const parsed = createManyResultSchema.safeParse(result);
    return parsed.success ? parsed.data.tasks.flatMap(({ statusMoves }) => statusMoves ?? []) : [];
  }
  if (
    type === CREATE_TASK_MUTATION ||
    type === UPDATE_TASK_MUTATION ||
    type === UPDATE_MANY_TASKS_MUTATION ||
    type === UNDO_TASK_BULK_MUTATION ||
    type === UNDO_TASK_DISPOSITION_MUTATION
  ) {
    const parsed = resultWithStatusMovesSchema.safeParse(result);
    return parsed.success ? (parsed.data.statusMoves ?? []) : [];
  }
  return [];
}

/** Notice for a Task write queued offline that replayed against a status deleted in the meantime. */
export function taskStatusMoveReplayNotice(
  type: string,
  result: unknown,
): Omit<TaskToastNotice, "id"> | undefined {
  const moves = statusMovesFromResult(type, result);
  const first = moves[0];
  if (!first) return undefined;
  const title =
    moves.length === 1
      ? `${first.taskIdentifier} moved to ${first.targetStatusName}`
      : moves.length === 2
        ? `${first.taskIdentifier} and 1 other moved to ${first.targetStatusName}`
        : `${first.taskIdentifier} and ${String(moves.length - 1)} others moved to ${first.targetStatusName}`;
  return {
    kind: "info",
    message: title,
    detail: `${first.deletedByName ?? "A Workspace member"} deleted ${first.sourceStatusName}.`,
    undoable: false,
  };
}
