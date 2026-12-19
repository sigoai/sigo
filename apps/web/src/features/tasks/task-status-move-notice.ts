import {
  CREATE_MANY_TASKS_MUTATION,
  CREATE_TASK_MUTATION,
  MOVE_TASK_BOARD_MUTATION,
  UNDO_TASK_BULK_MUTATION,
  UNDO_TASK_DISPOSITION_MUTATION,
  UPDATE_MANY_TASKS_MUTATION,
  UPDATE_TASK_MUTATION,
  taskStatusMoveNoticeSchema,
  type TaskStatusMoveNotice,
} from "@sigo/tasks/contract";
import { z } from "zod";

import type { TaskToastNotice } from "./workspace-tasks-sync-helpers.ts";

const TASK_STATUS_MOVE_MUTATIONS = [
  MOVE_TASK_BOARD_MUTATION,
  CREATE_TASK_MUTATION,
  CREATE_MANY_TASKS_MUTATION,
  UPDATE_TASK_MUTATION,
  UPDATE_MANY_TASKS_MUTATION,
  UNDO_TASK_BULK_MUTATION,
  UNDO_TASK_DISPOSITION_MUTATION,
] as const;

export type TaskStatusMoveMutationType = (typeof TASK_STATUS_MOVE_MUTATIONS)[number];

const taskStatusMoveMutationTypeSchema = z.enum(TASK_STATUS_MOVE_MUTATIONS);

export function isTaskStatusMoveMutationType(type: string): type is TaskStatusMoveMutationType {
  return taskStatusMoveMutationTypeSchema.safeParse(type).success;
}

const resultWithStatusMovesSchema = z.object({
  statusMoves: z.array(taskStatusMoveNoticeSchema).optional(),
});
const createManyResultSchema = z.object({
  tasks: z.array(resultWithStatusMovesSchema),
});

function readStatusMoves(result: unknown): readonly TaskStatusMoveNotice[] {
  const parsed = resultWithStatusMovesSchema.safeParse(result);
  return parsed.success ? (parsed.data.statusMoves ?? []) : [];
}

function readCreateManyStatusMoves(result: unknown): readonly TaskStatusMoveNotice[] {
  const parsed = createManyResultSchema.safeParse(result);
  return parsed.success ? parsed.data.tasks.flatMap(({ statusMoves }) => statusMoves ?? []) : [];
}

const statusMoveReaders: Readonly<
  Record<TaskStatusMoveMutationType, (result: unknown) => readonly TaskStatusMoveNotice[]>
> = {
  [MOVE_TASK_BOARD_MUTATION]: readStatusMoves,
  [CREATE_TASK_MUTATION]: readStatusMoves,
  [CREATE_MANY_TASKS_MUTATION]: readCreateManyStatusMoves,
  [UPDATE_TASK_MUTATION]: readStatusMoves,
  [UPDATE_MANY_TASKS_MUTATION]: readStatusMoves,
  [UNDO_TASK_BULK_MUTATION]: readStatusMoves,
  [UNDO_TASK_DISPOSITION_MUTATION]: readStatusMoves,
};

/** Notice for a Task write queued offline that replayed against a status deleted in the meantime. */
export function taskStatusMoveReplayNotice(
  type: TaskStatusMoveMutationType,
  result: unknown,
): Omit<TaskToastNotice, "id"> | undefined {
  const moves = statusMoveReaders[type](result);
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
