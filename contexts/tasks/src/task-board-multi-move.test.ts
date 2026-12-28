import { describe, expect, it } from "vitest";

import {
  DEFAULT_TASK_STATUSES,
  planTaskBoardMove,
  type TaskLabelRow,
  type TaskRow,
} from "./contract.ts";

const [backlog, planned, progress] = DEFAULT_TASK_STATUSES;

function task(id: string, manualOrderKey: string, statusId: string): TaskRow {
  return {
    id,
    number: 1,
    identifier: "PAY-1",
    title: id,
    statusId,
    priority: "none",
    assignee: null,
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

function label(id: string): TaskLabelRow {
  return {
    id,
    name: id,
    nameKey: id.toLowerCase(),
    description: "",
    color: "label-blue",
    groupId: null,
    mergedIntoId: null,
    archivedAt: null,
    deletedAt: null,
    createdBy: "ada",
    updatedBy: "ada",
    createdAt: 1,
    updatedAt: 1,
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

  it("swaps each selected Task from its own Label column and preserves unrelated labels", () => {
    const result = planTaskBoardMove({
      tasks: [
        { ...first, labelIds: ["Bug", "Checkout"] },
        { ...second, labelIds: ["Infra", "Checkout"] },
      ],
      sourceGroups: new Map([
        [first.id, { column: { dimension: "label", value: "Bug" } }],
        [second.id, { column: { dimension: "label", value: "Infra" } }],
      ]),
      destination: { column: { dimension: "label", value: "Improvement" } },
      destinationTasks: [],
      labels: new Map(["Bug", "Infra", "Checkout", "Improvement"].map((id) => [id, label(id)])),
      statuses: DEFAULT_TASK_STATUSES,
      ordering: "manual",
      canMutate: true,
    });
    expect(result.allowed).toBe(true);
    if (!result.allowed) throw new Error(result.reason);
    expect(result.positions).toMatchObject([
      { id: first.id, addLabelIds: ["Improvement"], removeLabelIds: ["Bug"] },
      { id: second.id, addLabelIds: ["Improvement"], removeLabelIds: ["Infra"] },
    ]);
    expect(
      (result.positions[0]?.manualOrderKey ?? "") < (result.positions[1]?.manualOrderKey ?? ""),
    ).toBe(true);
  });

  it("rejects a selection larger than the atomic mutation limit", () => {
    expect(
      plan(
        "manual",
        Array.from({ length: 501 }, (_, index) => task(String(index), "2", planned.id)),
      ),
    ).toEqual({
      allowed: false,
      reason: "Select up to 500 Tasks",
    });
  });
});
