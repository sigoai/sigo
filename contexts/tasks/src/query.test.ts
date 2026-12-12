import { performance } from "node:perf_hooks";

import { describe, expect, it } from "vitest";

import {
  DEFAULT_TASK_STATUSES,
  TASK_PRIORITIES,
  queryTasks,
  searchTasks,
  type TaskPriority,
  type TaskRow,
} from "./contract.ts";

function makeTask(overrides: Partial<TaskRow> & { readonly id: string }): TaskRow {
  return {
    number: 1,
    identifier: "PAY-1",
    title: "Default title",
    statusId: "status_planned",
    priority: "none",
    ownerId: null,
    dueDate: null,
    descriptionMarkdown: "",
    descriptionSource: "client",
    projectId: null,
    parentTaskId: null,
    createdBy: "acc-1",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    deletedAt: null,
    deletedBy: null,
    ...overrides,
  };
}

describe("Task local query engine", () => {
  const now = Date.UTC(2026, 11, 11, 12, 0, 0); // 2026-12-11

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

    const ranked = searchTasks(tasks, "pay");
    expect(ranked.map((hit) => hit.task.id)).toContain("t-41");
    expect(ranked[0]?.match.field).toBe("identifier");
  });

  it("matches multi-word queries across title and descriptionMarkdown with snippet metadata", () => {
    const tasks: TaskRow[] = [
      makeTask({
        id: "t-41",
        number: 41,
        identifier: "PAY-41",
        title: "Fix Safari pay click",
        descriptionMarkdown: "Customers on Safari 17 cannot complete payment.",
      }),
      makeTask({
        id: "t-45",
        number: 45,
        identifier: "PAY-45",
        title: "Safari 16 Apple Pay sheet fallback",
        descriptionMarkdown: "Repro shows the sheet opens on the second click only in WebKit.",
      }),
      makeTask({
        id: "t-37",
        number: 37,
        identifier: "PAY-37",
        title: "Checkout button redesign",
        descriptionMarkdown: "Double click guard kept for Safari 17 and iOS webviews.",
      }),
      makeTask({
        id: "t-99",
        number: 99,
        identifier: "PAY-99",
        title: "Safari dark mode icons",
        descriptionMarkdown: "Only visual tweaks, no pointer events.",
      }),
    ];

    const hits = searchTasks(tasks, "safari click");
    expect(hits.map((hit) => hit.task.id)).toEqual(["t-41", "t-45", "t-37"]);
    expect(hits[0]?.match.field).toBe("title");
    expect(hits[1]?.match.field).toBe("description");
    expect(hits[1]?.match.snippet.toLowerCase()).toContain("click");
    expect(hits[2]?.match.field).toBe("description");
    expect(hits[2]?.match.snippet.toLowerCase()).toContain("safari");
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

    // Warm up JIT once before measuring.
    queryTasks({
      tasks,
      statuses: DEFAULT_TASK_STATUSES,
      filters: { priorities: ["urgent", "high", "medium"] },
      search: "safari",
      now,
    });

    // Measure 1: full group + priority sort over all 10,000 Tasks.
    const t0 = performance.now();
    const allGrouped = queryTasks({
      tasks,
      statuses: DEFAULT_TASK_STATUSES,
      now,
    });
    const groupMs = performance.now() - t0;
    expect(allGrouped.totalCount).toBe(10_000);
    expect(groupMs).toBeLessThanOrEqual(50);

    // Measure 2: combined filter + group + search over 10,000 Tasks.
    const t1 = performance.now();
    const filteredAndSearched = queryTasks({
      tasks,
      statuses: DEFAULT_TASK_STATUSES,
      scope: "mine",
      currentAccountId: "acc-1",
      filters: {
        priorities: ["urgent", "high", "medium", "low"],
      },
      search: "webhook",
      now,
    });
    const filterSearchMs = performance.now() - t1;
    expect(filteredAndSearched.totalCount).toBeGreaterThan(0);
    expect(filterSearchMs).toBeLessThanOrEqual(50);

    // Measure 3: full-text search across 10,000 Tasks (title + description + identifier).
    const t2 = performance.now();
    const searchHits = searchTasks(tasks, "webhook", { limit: 50 });
    const searchMs = performance.now() - t2;
    expect(searchHits).toHaveLength(50);
    expect(searchMs).toBeLessThanOrEqual(50);
  });
});
