import process from "node:process";

import { describe, expect, it } from "vitest";

import {
  buildTaskLabelIndex,
  DEFAULT_TASK_STATUSES,
  TASK_PRIORITIES,
  queryTasks,
  selectSubTaskProgress,
  type TaskPriority,
  type TaskRow,
} from "./contract.ts";

function cpuMsSince(start: NodeJS.CpuUsage): number {
  const usage = process.cpuUsage(start);
  return (usage.user + usage.system) / 1000;
}

function makeTask(overrides: Partial<TaskRow> & { readonly id: string }): TaskRow {
  return {
    number: 1,
    identifier: "PAY-1",
    title: "Default title",
    statusId: "status_planned",
    priority: "none",
    ownerId: null,
    dueDate: null,
    labelIds: [],
    descriptionMarkdown: "",
    descriptionSource: "client",
    projectId: null,
    parentTaskId: null,
    sortKey: null,
    createdBy: "acc-1",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    deletedAt: null,
    deletedBy: null,
    ...overrides,
  };
}

describe("Direct sub-task progress", () => {
  it("counts Started statuses including review and excludes canceled and deleted Tasks", () => {
    const progress = selectSubTaskProgress(
      [
        makeTask({ id: "parent" }),
        makeTask({ id: "accepted", parentTaskId: "parent", statusId: "status_accepted" }),
        makeTask({ id: "working", parentTaskId: "parent", statusId: "status_in_progress" }),
        makeTask({ id: "review", parentTaskId: "parent", statusId: "status_in_review" }),
        makeTask({ id: "canceled", parentTaskId: "parent", statusId: "status_duplicate" }),
        makeTask({ id: "deleted", parentTaskId: "parent", deletedAt: 1 }),
        makeTask({ id: "grandchild", parentTaskId: "accepted" }),
        makeTask({ id: "canceled-only", parentTaskId: "grandchild", statusId: "status_canceled" }),
      ],
      DEFAULT_TASK_STATUSES,
    );
    expect(progress.get("parent")).toMatchObject({
      total: 3,
      completed: 1,
      started: 2,
      canceled: 1,
      counts: [
        { status: { id: "status_in_progress" }, count: 1 },
        { status: { id: "status_in_review" }, count: 1 },
        { status: { id: "status_accepted" }, count: 1 },
      ],
    });
    expect(progress.get("accepted")).toMatchObject({ total: 1, completed: 0 });
    expect(progress.get("grandchild")).toMatchObject({ total: 0, canceled: 1 });
    expect(progress.has("review")).toBe(false);
  });
});

describe("Task local query engine", () => {
  const now = Date.UTC(2026, 11, 11, 12, 0, 0); // 2026-12-11

  it("matches a group as any of its effective labels and counts a Task only once", () => {
    const bug = { id: "bug", nameKey: "bug", groupId: "type", mergedIntoId: null, deletedAt: null };
    const labels = buildTaskLabelIndex(
      [
        bug,
        { ...bug, id: "bug-alias", groupId: null, mergedIntoId: "bug" },
        { ...bug, id: "feature", nameKey: "feature" },
        { ...bug, id: "safari", nameKey: "safari", groupId: null },
      ],
      new Map([["type", {}]]),
    );
    const tasks = [
      makeTask({ id: "bug", labelIds: ["bug-alias", "safari"] }),
      makeTask({ id: "both", labelIds: ["bug", "feature", "safari"] }),
      makeTask({ id: "feature", labelIds: ["feature"] }),
      makeTask({ id: "safari", labelIds: ["safari"] }),
    ];
    const group = { groupId: "type" };
    const all = queryTasks({
      tasks,
      labelIndex: labels,
      filters: { labels: { any: [], all: [group, "safari"], none: [] } },
    });
    expect(all.groups.flatMap(({ tasks: entries }) => entries.map(({ id }) => id))).toEqual([
      "bug",
      "both",
    ]);
    expect(all.labelCounts.get(labels.groupOptions?.get(group.groupId) ?? null)).toBe(3);
    const none = queryTasks({
      tasks,
      labelIndex: labels,
      filters: { labels: { any: [], all: [], none: [group] } },
    });
    expect(none.groups.flatMap(({ tasks: entries }) => entries.map(({ id }) => id))).toEqual([
      "safari",
    ]);
  });

  it("combines label modes and counts each open Task under the other filters", () => {
    const bug = { id: "bug", nameKey: "bug", mergedIntoId: null, deletedAt: null };
    const labels = buildTaskLabelIndex([
      bug,
      { ...bug, id: "bugs", mergedIntoId: "bug" },
      { ...bug, id: "safari" },
      { ...bug, id: "deleted", deletedAt: 1 },
    ]);
    const result = queryTasks({
      tasks: [
        makeTask({ id: "open", projectId: "p", labelIds: ["bug", "bugs"] }),
        makeTask({ id: "excluded", projectId: "p", labelIds: ["bugs", "safari"] }),
        makeTask({ id: "closed", projectId: "p", labelIds: ["bugs"], statusId: "status_accepted" }),
        makeTask({ id: "empty", projectId: "p", labelIds: ["deleted"] }),
        makeTask({ id: "other", projectId: "q", labelIds: ["bug"] }),
      ],
      labelIndex: labels,
      filters: { projectIds: ["p"], labels: { any: ["bugs"], all: ["deleted"], none: ["safari"] } },
    });
    expect(result.groups.flatMap(({ tasks }) => tasks.map(({ id }) => id))).toEqual([
      "open",
      "closed",
    ]);
    expect(result.openCount).toBe(1);
    expect(result.totalCount).toBe(2);
    expect(result.labelCounts).toEqual(
      new Map([
        ["bug", 2],
        ["safari", 1],
        [null, 1],
      ]),
    );
  });

  it("filters root and nested Tasks by their effective Project", () => {
    const result = queryTasks({
      tasks: [
        makeTask({ id: "root", projectId: "p" }),
        makeTask({ id: "child", parentTaskId: "root", projectId: "p" }),
        makeTask({ id: "other", projectId: "q" }),
      ],
      filters: { projectIds: ["p"] },
      now,
    });
    expect(result.groups.flatMap(({ tasks }) => tasks.map(({ id }) => id))).toEqual([
      "root",
      "child",
    ]);
  });

  it("nests matching siblings in shared order and keeps filtered or cross-category children visible", () => {
    const tasks = [
      makeTask({ id: "root", statusId: "status_in_progress", priority: "low" }),
      makeTask({
        id: "second",
        parentTaskId: "root",
        sortKey: "a1",
        statusId: "status_in_review",
        priority: "urgent",
        ownerId: "me",
      }),
      makeTask({
        id: "first",
        parentTaskId: "root",
        sortKey: "a0",
        statusId: "status_in_progress",
        ownerId: "me",
      }),
      makeTask({
        id: "grandchild",
        parentTaskId: "first",
        sortKey: "a0",
        statusId: "status_in_review",
      }),
      makeTask({ id: "planned", parentTaskId: "root", sortKey: "a2" }),
    ];

    const nested = queryTasks({ tasks, list: { subTasks: "nested" } });
    const rows = nested.groups.flatMap((group) => group.listRows ?? []);
    expect(rows.map(({ task, depth, expanded }) => [task.id, depth, expanded])).toEqual([
      ["root", 0, true],
      ["first", 1, true],
      ["grandchild", 2, undefined],
      ["second", 1, undefined],
      ["planned", 0, undefined],
    ]);
    expect(nested.groups.map(({ category, count }) => [category, count])).toEqual([
      ["started", 4],
      ["unstarted", 1],
    ]);

    const mine = queryTasks({
      tasks,
      list: { subTasks: "nested" },
      scope: "mine",
      currentAccountId: "me",
    });
    expect(mine.groups[0]?.listRows?.map(({ task, depth }) => [task.id, depth])).toEqual([
      ["second", 0],
      ["first", 0],
    ]);
    const collapsed = queryTasks({
      tasks,
      list: { subTasks: "nested", collapsedTaskIds: new Set(["root"]) },
    });
    expect(collapsed.totalCount).toBe(5);
    expect(collapsed.groups[0]).toMatchObject({
      count: 4,
      listRows: [{ task: { id: "root" }, expanded: false }],
    });

    const flat = queryTasks({ tasks, list: { subTasks: "flat" } });
    expect(flat.groups[0]?.listRows?.map(({ task, depth }) => [task.id, depth])).toEqual([
      ["second", 0],
      ["root", 0],
      ["first", 0],
      ["grandchild", 0],
    ]);
    const hidden = queryTasks({ tasks, list: { subTasks: "hidden" }, search: "default" });
    expect(hidden.totalCount).toBe(1);
    expect([...hidden.matchesByTaskId.keys()]).toEqual(["root"]);
    expect(hidden.groups.flatMap(({ tasks }) => tasks.map(({ id }) => id))).toEqual(["root"]);
  });

  it("groups by category in Started -> Unstarted -> Backlog -> folded Completed/Canceled order and sorts by priority within groups", () => {
    const tasks: TaskRow[] = [
      makeTask({
        id: "t-backlog",
        number: 1,
        identifier: "PAY-1",
        statusId: "status_backlog",
        priority: "low",
      }),
      makeTask({
        id: "t-started-low",
        number: 2,
        identifier: "PAY-2",
        statusId: "status_in_progress",
        priority: "low",
      }),
      makeTask({
        id: "t-started-urgent",
        number: 3,
        identifier: "PAY-3",
        statusId: "status_in_review",
        priority: "urgent",
      }),
      makeTask({
        id: "t-started-high",
        number: 4,
        identifier: "PAY-4",
        statusId: "status_changes_requested",
        priority: "high",
      }),
      makeTask({
        id: "t-done",
        number: 5,
        identifier: "PAY-5",
        statusId: "status_accepted",
        priority: "medium",
      }),
      makeTask({
        id: "t-canceled",
        number: 6,
        identifier: "PAY-6",
        statusId: "status_duplicate",
        priority: "none",
      }),
    ];

    const result = queryTasks({ tasks, statuses: DEFAULT_TASK_STATUSES, now });

    // Empty open group (`unstarted`) is omitted by default.
    expect(result.groups.map((g) => g.category)).toEqual([
      "started",
      "backlog",
      "completed",
      "canceled",
    ]);
    expect(result.groups[0]?.defaultFolded).toBe(false);
    expect(result.groups[0]?.tasks.map((t) => t.id)).toEqual([
      "t-started-urgent",
      "t-started-high",
      "t-started-low",
    ]);
    expect(result.groups[2]?.defaultFolded).toBe(true);
    expect(result.groups[2]?.count).toBe(1);
    expect(result.groups[3]?.defaultFolded).toBe(true);
    expect(result.groups[3]?.count).toBe(1);
    expect(result.totalCount).toBe(6);
  });

  it("filters by My tasks / All tasks, Status, Priority, Owner (including unassigned), and Due date", () => {
    const tasks: TaskRow[] = [
      makeTask({
        id: "t-1",
        number: 1,
        identifier: "PAY-1",
        ownerId: "acc-me",
        priority: "urgent",
        statusId: "status_in_progress",
        dueDate: "2026-12-10", // overdue
      }),
      makeTask({
        id: "t-2",
        number: 2,
        identifier: "PAY-2",
        ownerId: "acc-me",
        priority: "medium",
        statusId: "status_planned",
        dueDate: "2026-12-15", // due within 7 days
      }),
      makeTask({
        id: "t-3",
        number: 3,
        identifier: "PAY-3",
        ownerId: "acc-other",
        priority: "high",
        statusId: "status_planned",
        dueDate: "2027-01-20", // later
      }),
      makeTask({
        id: "t-4",
        number: 4,
        identifier: "PAY-4",
        ownerId: null,
        priority: "none",
        statusId: "status_backlog",
        dueDate: null,
      }),
    ];

    const mine = queryTasks({
      tasks,
      statuses: DEFAULT_TASK_STATUSES,
      scope: "mine",
      currentAccountId: "acc-me",
      now,
    });
    expect(mine.groups.flatMap((g) => g.tasks.map((t) => t.id))).toEqual(["t-1", "t-2"]);

    const overdue = queryTasks({
      tasks,
      statuses: DEFAULT_TASK_STATUSES,
      filters: { dueDate: "overdue" },
      now,
    });
    expect(overdue.groups.flatMap((g) => g.tasks.map((t) => t.id))).toEqual(["t-1"]);

    const dueSoon = queryTasks({
      tasks,
      statuses: DEFAULT_TASK_STATUSES,
      filters: { dueDate: "due_soon" },
      now,
    });
    expect(dueSoon.groups.flatMap((g) => g.tasks.map((t) => t.id))).toEqual(["t-2"]);

    const unassigned = queryTasks({
      tasks,
      statuses: DEFAULT_TASK_STATUSES,
      filters: { ownerIds: [null] },
      now,
    });
    expect(unassigned.groups.flatMap((g) => g.tasks.map((t) => t.id))).toEqual(["t-4"]);

    const filteredCombo = queryTasks({
      tasks,
      statuses: DEFAULT_TASK_STATUSES,
      filters: {
        statusIds: ["status_planned"],
        priorities: ["high", "medium"],
      },
      now,
    });
    expect(filteredCombo.groups.flatMap((g) => g.tasks.map((t) => t.id))).toEqual(["t-3", "t-2"]);
    expect(Object.fromEntries(filteredCombo.statusCounts)).toEqual({
      status_planned: 2,
    });

    const statusCounts = queryTasks({
      tasks,
      statuses: DEFAULT_TASK_STATUSES,
      filters: { statusIds: ["status_backlog"], priorities: ["urgent", "medium"] },
      now,
    });
    expect(statusCounts.groups.flatMap((g) => g.tasks.map((t) => t.id))).toEqual([]);
    expect(Object.fromEntries(statusCounts.statusCounts)).toEqual({
      status_in_progress: 1,
      status_planned: 1,
    });
  });

  it("searches across identifier/number, title, and descriptionMarkdown with snippet metadata", () => {
    const tasks: TaskRow[] = [
      makeTask({
        id: "t-41",
        number: 41,
        identifier: "PAY-41",
        title: "Fix Safari checkout button",
        descriptionMarkdown: "Users on iOS 17 cannot complete Apple Pay.",
      }),
      makeTask({
        id: "t-42",
        number: 42,
        identifier: "PAY-42",
        title: "Update webhook retries",
        descriptionMarkdown: "Handle Stripe idempotency keys and exponential backoff cleanly.",
      }),
      makeTask({
        id: "t-43",
        number: 43,
        identifier: "PAY-43",
        title: "Clean up logs",
        descriptionMarkdown: "Unrelated cleanup work.",
      }),
    ];

    const byId = queryTasks({ tasks, statuses: DEFAULT_TASK_STATUSES, search: "pay-41", now });
    expect(byId.totalCount).toBe(1);
    expect(byId.matchesByTaskId.get("t-41")?.field).toBe("identifier");

    const byNumber = queryTasks({ tasks, statuses: DEFAULT_TASK_STATUSES, search: "42", now });
    expect(byNumber.totalCount).toBe(1);
    expect(byNumber.matchesByTaskId.get("t-42")?.field).toBe("identifier");

    const byDescription = queryTasks({
      tasks,
      statuses: DEFAULT_TASK_STATUSES,
      search: "idempotency",
      now,
    });
    expect(byDescription.totalCount).toBe(1);
    const match = byDescription.matchesByTaskId.get("t-42");
    expect(match?.field).toBe("description");
    expect(match?.snippet.toLowerCase()).toContain("idempotency");
  });

  it("completes filter + group + search over 10,000 Tasks in <= 50ms", () => {
    const statusIds = DEFAULT_TASK_STATUSES.map((s) => s.id);
    const owners = ["acc-1", "acc-2", "acc-3", "acc-4", null] as const;
    const dueDates = ["2026-12-09", "2026-12-14", "2027-01-15", null] as const;

    const tasks: TaskRow[] = Array.from({ length: 10_000 }, (_, i) => {
      const num = i + 1;
      const priority: TaskPriority = TASK_PRIORITIES[i % TASK_PRIORITIES.length] ?? "none";
      const statusId = statusIds[i % statusIds.length] ?? "status_planned";
      const ownerId = owners[i % owners.length] ?? null;
      const dueDate = dueDates[i % dueDates.length] ?? null;
      const hasKeyword = i % 10 === 0;
      return makeTask({
        id: `task-${String(num)}`,
        number: num,
        identifier: `PAY-${String(num)}`,
        title: hasKeyword
          ? `Fix Safari payment flow #${String(num)}`
          : `Regular work item #${String(num)}`,
        statusId,
        parentTaskId: i % 48 < 8 ? null : `task-${String(num - 8)}`,
        sortKey: i % 48 < 8 ? null : "a0",
        priority,
        ownerId,
        dueDate,
        descriptionMarkdown:
          i % 15 === 0
            ? "Investigate checkout latency and Stripe webhook retries in production."
            : "Standard task notes for local replica benchmark.",
        updatedAt: 1_700_000_000_000 + i,
      });
    });

    // Warm up each measured path before timing it, then measure process CPU time so parallel Vitest
    // scheduling does not skew the budget and cold JIT compilation is not charged to the query.
    const groupedOptions = {
      tasks,
      list: { subTasks: "nested" as const },
      statuses: DEFAULT_TASK_STATUSES,
      now,
    };
    queryTasks(groupedOptions);

    // Measure 1: full group + priority sort over all 10,000 Tasks.
    const t0 = process.cpuUsage();
    const allGrouped = queryTasks(groupedOptions);
    const groupMs = cpuMsSince(t0);
    expect(allGrouped.totalCount).toBe(10_000);
    expect(groupMs).toBeLessThanOrEqual(50);

    const filteredOptions = {
      tasks,
      statuses: DEFAULT_TASK_STATUSES,
      scope: "mine" as const,
      list: { subTasks: "nested" as const },
      currentAccountId: "acc-1",
      filters: {
        priorities: ["urgent", "high", "medium", "low"] as const,
      },
      search: "webhook",
      now,
    };
    queryTasks(filteredOptions);

    // Measure 2: combined filter + group + search over 10,000 Tasks.
    const t1 = process.cpuUsage();
    const filteredAndSearched = queryTasks(filteredOptions);
    const filterSearchMs = cpuMsSince(t1);
    expect(filteredAndSearched.totalCount).toBeGreaterThan(0);
    expect(filterSearchMs).toBeLessThanOrEqual(50);

    const label = { id: "bug", nameKey: "bug", mergedIntoId: null, deletedAt: null };
    const labelIndex = buildTaskLabelIndex([
      label,
      { ...label, id: "bugs", mergedIntoId: "bug" },
      { ...label, id: "safari" },
    ]);
    const labeled: TaskRow[] = [];
    for (const [index, task] of tasks.entries()) {
      const labelIds =
        index % 4 === 0 ? ["bug", "bugs", "safari"] : index % 4 === 1 ? ["bugs"] : [];
      labeled.push({ ...task, labelIds });
    }
    const labelOptions = {
      tasks: labeled,
      labelIndex,
      filters: { labels: { any: ["bugs"], all: [], none: ["safari"] } },
    };
    queryTasks(labelOptions);
    const startLabels = process.cpuUsage();
    const labelResults = queryTasks(labelOptions);
    const elapsedLabels = cpuMsSince(startLabels);
    expect(labelResults.totalCount).toBe(2_500);
    expect(
      labelResults.groups.flatMap(({ tasks }) => tasks).some(({ id }) => id === "task-2"),
    ).toBe(true);
    expect(elapsedLabels).toBeLessThanOrEqual(50);
  });
});
