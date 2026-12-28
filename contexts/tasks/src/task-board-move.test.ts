import { describe, expect, it } from "vitest";

import {
  DEFAULT_TASK_STATUSES,
  planTaskBoardMove,
  type TaskBoardGroup,
  type TaskLabelRow,
  type TaskRow,
} from "./contract.ts";

const [source, target] = DEFAULT_TASK_STATUSES;
const makeLabel = (id: string, name: string): TaskLabelRow => ({
  id,
  name,
  nameKey: name.toLowerCase(),
  description: "",
  color: "label-gray",
  groupId: null,
  mergedIntoId: null,
  archivedAt: null,
  deletedAt: null,
  createdBy: "ada",
  updatedBy: "ada",
  createdAt: 1,
  updatedAt: 1,
});
function task(id: string, key: string, statusId = source.id): TaskRow {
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

  it("changes priority and clears an Assignee without changing Manual order in a sorted view", () => {
    const result = planTaskBoardMove({
      tasks: [{ ...moving, priority: "high", assignee: { kind: "member", accountId: "ada" } }],
      destination: {
        column: { dimension: "priority", value: null },
        lane: { dimension: "assignee", value: null },
      },
      destinationTasks: [],
      statuses: DEFAULT_TASK_STATUSES,
      ordering: "priority",
      canMutate: true,
    });
    expect(result).toEqual({
      allowed: true,
      positions: [{ id: moving.id, priority: "none", assignee: null }],
      lines: ["Priority \u2192 No priority", "Assignee \u2192 Unassigned", "Placed by Priority"],
    });
  });

  it("rejects two dimensions that both modify the same property", () => {
    expect(
      planTaskBoardMove({
        tasks: [moving],
        destination: {
          column: { dimension: "priority", value: "urgent" },
          lane: { dimension: "priority", value: "high" },
        },
        destinationTasks: [],
        statuses: DEFAULT_TASK_STATUSES,
        ordering: "manual",
        canMutate: true,
      }),
    ).toEqual({ allowed: false, reason: "Columns and Swimlanes must use different properties" });
  });

  const bug = makeLabel("bug", "Bug");
  const copy = makeLabel("copy", "Copy");
  const existing = makeLabel("existing", "Existing");
  it("counts actual label operations and the changed status separately in a two-dimensional move", () => {
    const tasks = [
      { ...task("one", "aV"), labelIds: [bug.id] },
      { ...task("two", "bV"), labelIds: [bug.id] },
      { ...task("three", "cV", target.id), labelIds: [existing.id] },
    ];
    const result = planTaskBoardMove({
      tasks,
      destination: {
        column: { dimension: "status", value: target.id },
        lane: { dimension: "label", value: copy.id },
      },
      destinationTasks: [],
      sourceGroups: new Map(
        tasks.map((row) => [
          row.id,
          {
            column: { dimension: "status", value: row.statusId },
            lane: { dimension: "label", value: row.labelIds[0] },
          },
        ]),
      ),
      statuses: DEFAULT_TASK_STATUSES,
      labels: new Map([
        [bug.id, bug],
        [existing.id, existing],
        [copy.id, copy],
      ]),
      canMutate: true,
      ordering: "priority",
    });
    expect(result).toMatchObject({
      allowed: true,
      lines: [
        "Status → Planned · 2 Tasks",
        "Swap Bug for Copy · 2 Tasks; Swap Existing for Copy · 1 Task",
        "Placed by Priority",
      ],
    });
  });
  it("moves to a new status and swaps only the source label lane", () => {
    const row = { ...moving, labelIds: [bug.id, existing.id] };
    const result = planTaskBoardMove({
      tasks: [row],
      sourceGroups: new Map([
        [
          row.id,
          {
            column: { dimension: "status", value: source.id },
            lane: { dimension: "label", value: bug.id },
          },
        ],
      ]),
      destination: {
        column: { dimension: "status", value: target.id },
        lane: { dimension: "label", value: copy.id },
      },
      destinationTasks: [],
      statuses: DEFAULT_TASK_STATUSES,
      labels: new Map([
        [bug.id, bug],
        [copy.id, copy],
        [existing.id, existing],
      ]),
      ordering: "manual",
      canMutate: true,
    });
    expect(result).toMatchObject({
      allowed: true,
      positions: [
        {
          id: row.id,
          statusId: target.id,
          addLabelIds: [copy.id],
          removeLabelIds: [bug.id],
          manualOrderKey: expect.any(String),
        },
      ],
      lines: ["Status \u2192 Planned", "Swap Bug for Copy"],
    });
  });
  const assigned = {
    ...moving,
    assignee: { kind: "member", accountId: "ada" },
    projectId: "active",
    labelIds: [bug.id, existing.id],
  };
  const groupMove = (column: TaskBoardGroup, source?: TaskBoardGroup, task = assigned) =>
    planTaskBoardMove({
      tasks: [task],
      destination: { column },
      destinationTasks: [],
      statuses: DEFAULT_TASK_STATUSES,
      canMutate: true,
      ordering: "priority",
      members: [
        { accountId: "ada", name: "Ada", role: "owner" },
        { accountId: "bea", name: "Bea", role: "member" },
        { accountId: "guest", name: "Guest", role: "guest" },
      ],
      projects: new Map([
        ["active", { name: "Active", status: "planned", deletedAt: null }],
        ["another", { name: "Another", status: "paused", deletedAt: null }],
        ["closed", { name: "Closed", status: "completed", deletedAt: null }],
      ]),
      labels: new Map([
        [bug.id, bug],
        [copy.id, copy],
        [existing.id, existing],
      ]),
      ...(source && { sourceGroups: new Map([[task.id, { column: source }]]) }),
    });

  it.each([
    [{ dimension: "priority", value: "urgent" }, { priority: "urgent" }],
    [{ dimension: "assignee", value: "bea" }, { assignee: { kind: "member", accountId: "bea" } }],
    [{ dimension: "assignee", value: null }, { assignee: null }],
    [{ dimension: "project", value: "another" }, { projectId: "another" }],
    [{ dimension: "project", value: null }, { projectId: null }],
    [
      { dimension: "label", value: "copy" },
      { addLabelIds: ["copy"], removeLabelIds: ["bug"] },
    ],
    [{ dimension: "label", value: null }, { removeLabelIds: ["bug"] }],
  ] as const)("plans a property move to %j", (column, patch) => {
    expect(groupMove(column, { dimension: "label", value: "bug" })).toMatchObject({
      allowed: true,
      positions: [{ id: assigned.id, ...patch }],
    });
  });

  it.each([
    [{ dimension: "status", value: null }, "Status is no longer available"],
    [{ dimension: "assignee", value: "guest" }, "Assignee is no longer available"],
    [{ dimension: "project", value: "closed" }, "Project is Completed"],
    [{ dimension: "label", value: "unknown" }, "Label is no longer available"],
  ] as const)("denies an unavailable target %j", (column, reason) => {
    expect(groupMove(column)).toEqual({ allowed: false, reason });
  });

  it("denies moving a sub-task to a different Project", () => {
    expect(
      groupMove({ dimension: "project", value: null }, undefined, {
        ...assigned,
        parentTaskId: "parent",
      }),
    ).toEqual({ allowed: false, reason: "A sub-task follows its parent's Project" });
  });
});
