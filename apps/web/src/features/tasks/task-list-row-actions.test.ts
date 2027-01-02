import { DEFAULT_TASK_STATUSES, type TaskRow, type TaskStatusRow } from "@sigo/tasks/contract";
import { describe, expect, it, vi } from "vitest";

import { taskListRowActions } from "./task-list-row-actions.ts";

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

function task(statusId: string): TaskRow {
  return {
    id: "t-1",
    number: 1,
    identifier: "PAY-1",
    title: "Moved Task",
    statusId,
    priority: "none",
    assignee: null,
    dueDate: null,
    descriptionMarkdown: "",
    descriptionSource: "client",
    projectId: null,
    outcomeId: null,
    parentTaskId: null,
    subTaskOrderKey: null,
    manualOrderKey: "aV",
    labelIds: [],
    createdBy: "acc-mei",
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    deletedBy: null,
  };
}

const alias: TaskStatusRow = {
  ...DEFAULT_TASK_STATUSES.find((status) => status.id === "status_in_review")!,
  id: "status_old_review",
  name: "Old review",
  nameKey: "old review",
  mergedIntoId: "status_in_review",
  deletedAt: NOW,
};

describe("taskListRowActions", () => {
  const statuses = [...DEFAULT_TASK_STATUSES, alias];
  const statusById = new Map(statuses.map((status) => [status.id, status]));

  it("ignores selecting the resolved status of a Task stored in a deleted status", () => {
    const updateTask = vi.fn();
    const actions = taskListRowActions({
      updateTask,
      closePicker: vi.fn(),
      workspaceKey: "PAY",
      statusById,
      memberNameById: new Map(),
    });

    actions.handleChangeStatus(task("status_old_review"), "status_in_review");
    expect(updateTask).not.toHaveBeenCalled();

    actions.handleChangeStatus(task("status_old_review"), "status_accepted");
    expect(updateTask).toHaveBeenCalledWith(
      expect.objectContaining({ id: "t-1" }),
      { statusId: "status_accepted" },
      "PAY-1 moved to Done",
    );
  });
});
