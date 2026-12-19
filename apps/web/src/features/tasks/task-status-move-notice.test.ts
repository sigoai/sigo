import { describe, expect, it } from "vitest";

import {
  isTaskStatusMoveMutationType,
  taskStatusMoveReplayNotice,
} from "./task-status-move-notice.ts";

const move = {
  taskId: "task-1",
  taskIdentifier: "PAY-41",
  sourceStatusId: "staging",
  sourceStatusName: "Staging",
  targetStatusId: "status_in_review",
  targetStatusName: "In review",
  deletedByAccountId: "mei",
  deletedByName: "Mei",
};

describe("taskStatusMoveReplayNotice", () => {
  it("reports a deleted status write with the target and deleter", () => {
    expect(
      taskStatusMoveReplayNotice("tasks.update", { task: { id: "task-1" }, statusMoves: [move] }),
    ).toEqual({
      kind: "info",
      message: "PAY-41 moved to In review",
      detail: "Mei deleted Staging.",
      undoable: false,
    });
  });

  it("flattens status moves from Task creation batches and ignores unrelated results", () => {
    expect(
      taskStatusMoveReplayNotice("tasks.createMany", {
        operationId: "op",
        tasks: [
          { task: { id: "task-1" }, statusMoves: [move] },
          {
            task: { id: "task-2" },
            statusMoves: [{ ...move, taskId: "task-2", taskIdentifier: "PAY-42" }],
          },
        ],
      }),
    ).toMatchObject({
      message: "PAY-41 and 1 other moved to In review",
      detail: "Mei deleted Staging.",
    });
    expect(taskStatusMoveReplayNotice("tasks.update", { task: { id: "task-1" } })).toBeUndefined();
    expect(
      taskStatusMoveReplayNotice("tasks.update", { statusMoves: "not-an-array" }),
    ).toBeUndefined();
    expect(isTaskStatusMoveMutationType("tasks.update")).toBe(true);
    expect(isTaskStatusMoveMutationType("taskStatuses.delete")).toBe(false);
  });
});
