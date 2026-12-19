import { describe, expect, it } from "vitest";

import { DEFAULT_TASK_STATUSES, planTaskBoardMove, type TaskRow } from "./contract.ts";

const [source, target] = DEFAULT_TASK_STATUSES;
function task(id: string, key: string, statusId = source.id): TaskRow {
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
    manualOrderKey: key,
    labelIds: [],
    createdBy: "ada",
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    deletedBy: null,
  };
}

describe("Task board moves", () => {
  const moving = task("moving", "2");
  const left = task("left", "4", target.id);
  const right = task("right", "8", target.id);
  const plan = (ordering: "manual" | "priority", canMutate = true, statusId = target.id) =>
    planTaskBoardMove({
      tasks: [moving],
      destination: { column: { dimension: "status", value: statusId }, beforeTaskId: right.id },
      destinationTasks: [left, right],
      statuses: DEFAULT_TASK_STATUSES,
      ordering,
      canMutate,
    });

  it("sets status and inserts between visible neighbors in Manual order", () => {
    const result = plan("manual");
    expect(result.allowed).toBe(true);
    if (!result.allowed) throw new Error(result.reason);
    expect(result.positions).toMatchObject([{ id: moving.id, statusId: target.id }]);
    const key = result.positions[0]?.manualOrderKey ?? "";
    expect(key > "4").toBe(true);
    expect(key < "8").toBe(true);
  });

  it.each([
    [
      "priority",
      true,
      target.id,
      {
        allowed: true,
        positions: [{ id: moving.id, statusId: target.id }],
        lines: ["Status \u2192 Planned", "Placed by Priority"],
      },
    ],
    ["manual", false, target.id, { allowed: false, reason: "Guests can't edit" }],
    ["manual", true, "unknown", { allowed: false, reason: "Status is no longer available" }],
  ] as const)("plans %s, editable=%s, target=%s", (ordering, editable, statusId, expected) => {
    expect(plan(ordering, editable, statusId)).toEqual(expected);
  });

  it("changes priority and clears an owner without changing Manual order in a sorted view", () => {
    const result = planTaskBoardMove({
      tasks: [{ ...moving, priority: "high", ownerId: "ada" }],
      destination: {
        column: { dimension: "priority", value: null },
        lane: { dimension: "owner", value: null },
      },
      destinationTasks: [],
      statuses: DEFAULT_TASK_STATUSES,
      ordering: "priority",
      canMutate: true,
    });
    expect(result).toEqual({
      allowed: true,
      positions: [{ id: moving.id, priority: "none", ownerId: null }],
      lines: ["Priority \u2192 No priority", "Owner \u2192 No owner", "Placed by Priority"],
    });
  });
});
