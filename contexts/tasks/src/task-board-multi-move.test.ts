import { describe, expect, it } from "vitest";

import { DEFAULT_TASK_STATUSES, planTaskBoardMove, type TaskRow } from "./contract.ts";

const [backlog, planned, progress] = DEFAULT_TASK_STATUSES;

function task(id: string, manualOrderKey: string, statusId: string): TaskRow {
  return {
    id,
    number: 1,
    identifier: "PAY-1",
    title: id,
    statusId,
    priority: "none",
    ownerId: null,
    dueDate: null,
    descriptionMarkdown: "",
    descriptionSource: "client",
    projectId: null,
    parentTaskId: null,
    subTaskOrderKey: null,
    manualOrderKey,
    labelIds: [],
    createdBy: "ada",
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    deletedBy: null,
  };
}

describe("Moving multiple selected Tasks", () => {
  const first = task("first", "2", planned.id);
  const second = task("second", "3", progress.id);
  const third = task("third", "6", backlog.id);
  const before = task("before", "4", backlog.id);
  const after = task("after", "8", backlog.id);

  function plan(ordering: "manual" | "priority", tasks = [first, second, third]) {
    return planTaskBoardMove({
      tasks,
      destination: { column: { dimension: "status", value: backlog.id }, beforeTaskId: after.id },
      destinationTasks: [before, third, after],
      statuses: DEFAULT_TASK_STATUSES,
      ordering,
      canMutate: true,
    });
  }

  it("assigns consecutive keys in relative order, excluding selected neighbors", () => {
    const result = plan("manual", [first, second, third, second]);
    expect(result.allowed).toBe(true);
    if (!result.allowed) throw new Error(result.reason);
    expect(result.positions).toMatchObject([
      { id: first.id, statusId: backlog.id },
      { id: second.id, statusId: backlog.id },
      { id: third.id },
    ]);
    const keys = result.positions.map(({ manualOrderKey }) => manualOrderKey ?? "");
    expect(new Set(keys).size).toBe(3);
    expect(keys).toEqual([...keys].sort());
    expect(keys.every((key) => before.manualOrderKey < key && key < after.manualOrderKey)).toBe(
      true,
    );
  });

  it("patches only changed properties when sorted and keeps Manual order keys", () => {
    const result = plan("priority");
    expect(result.allowed).toBe(true);
    if (!result.allowed) throw new Error(result.reason);
    expect(result.positions).toEqual([
      { id: first.id, statusId: backlog.id },
      { id: second.id, statusId: backlog.id },
    ]);
  });

  it("rejects the entire move when a selected Task is deleted", () => {
    expect(plan("manual", [first, { ...second, deletedAt: 2 }])).toEqual({
      allowed: false,
      reason: "Task is no longer available",
    });
  });
});
