import type { TaskRow } from "@sigo/tasks/contract";
import { describe, expect, it } from "vitest";

import { taskPlaceIn } from "./task-source-list.ts";

function row(id: string, deletedAt: number | null = null): TaskRow {
  return {
    id,
    title: id,
    number: 1,
    identifier: null,
    statusId: "status_planned",
    priority: "none",
    assignee: null,
    dueDate: null,
    descriptionMarkdown: "",
    descriptionSource: "markdown",
    projectId: null,
    outcomeId: null,
    parentTaskId: null,
    subTaskOrderKey: null,
    manualOrderKey: "a",
    labelIds: [],
    createdBy: "account",
    createdAt: 0,
    updatedAt: 0,
    deletedAt,
    deletedBy: null,
  };
}

describe("taskPlaceIn", () => {
  const rows = [row("a"), row("b"), row("c"), row("gone", 1)];

  it("follows the order of the list and not of the replica", () => {
    expect(taskPlaceIn(["c", "a", "b"], "a", rows)).toMatchObject({
      position: 2,
      total: 3,
      previous: { id: "c" },
      next: { id: "b" },
    });
  });

  it("has nothing beside the ends", () => {
    expect(taskPlaceIn(["a", "b"], "a", rows)?.previous).toBeUndefined();
    expect(taskPlaceIn(["a", "b"], "b", rows)?.next).toBeUndefined();
  });

  it("steps over a Task that was deleted since", () => {
    expect(taskPlaceIn(["a", "gone", "b"], "a", rows)).toMatchObject({
      position: 1,
      total: 2,
      next: { id: "b" },
    });
  });

  it("is empty for a Task that was not opened from the list", () => {
    expect(taskPlaceIn(["a"], "b", rows)).toBeUndefined();
  });
});
