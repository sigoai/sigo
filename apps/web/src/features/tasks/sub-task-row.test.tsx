import { DEFAULT_TASK_STATUSES, type TaskRow, type TaskStatusRow } from "@sigo/tasks/contract";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SubTaskRow } from "./sub-task-row.tsx";

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

const alias: TaskStatusRow = {
  ...DEFAULT_TASK_STATUSES.find((status) => status.id === "status_in_review")!,
  id: "status_old_review",
  name: "Old review",
  nameKey: "old review",
  mergedIntoId: "status_in_review",
  deletedAt: NOW,
};

const task: TaskRow = {
  id: "t-1",
  number: 1,
  identifier: "PAY-1",
  title: "Sub-task",
  statusId: "status_old_review",
  priority: "none",
  assignee: null,
  dueDate: null,
  descriptionMarkdown: "",
  descriptionSource: "client",
  projectId: null,
  outcomeId: null,
  parentTaskId: "parent",
  subTaskOrderKey: "a0",
  manualOrderKey: "aV",
  labelIds: [],
  createdBy: "acc-mei",
  createdAt: NOW,
  updatedAt: NOW,
  deletedAt: null,
  deletedBy: null,
};

describe("SubTaskRow", () => {
  afterEach(() => cleanup());

  it("ignores selecting the resolved status of a sub-task stored in a deleted status", async () => {
    const onUpdate = vi.fn();
    const statuses = [...DEFAULT_TASK_STATUSES, alias];
    const user = userEvent.setup();
    render(
      <SubTaskRow
        task={task}
        move={undefined}
        statuses={statuses}
        members={[]}
        progress={undefined}
        depth={1}
        canMutate
        now={NOW}
        expanded={false}
        onToggle={undefined}
        onOpenTask={vi.fn()}
        onUpdate={onUpdate}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Status: In review" }));
    const picker = screen.getByRole("dialog", { name: "Change status" });
    await user.click(within(picker).getByRole("option", { name: "In review, current" }));
    expect(onUpdate).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Status: In review" }));
    const nextPicker = screen.getByRole("dialog", { name: "Change status" });
    await user.click(within(nextPicker).getByRole("option", { name: "Done" }));
    expect(onUpdate).toHaveBeenCalledWith(
      task,
      { statusId: "status_accepted" },
      "PAY-1 moved to Done",
    );
  });
});
