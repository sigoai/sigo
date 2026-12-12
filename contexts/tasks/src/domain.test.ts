import { describe, expect, it } from "vitest";

import {
  DEFAULT_NEW_TASK_STATUS_ID,
  DEFAULT_TASK_STATUSES,
  TASK_CATEGORY_LIST_ORDER,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_PRIORITY_WEIGHT,
  TASK_RESTORE_WINDOW_DAYS,
  TASK_RESTORE_WINDOW_MS,
  TASK_STATUS_CATEGORIES,
  canBeTaskOwner,
  canMutateTasks,
  canRestoreTask,
  classifyTaskDueDate,
  collapseTaskTimeline,
  compareTaskPriority,
  formatTaskBranchName,
  formatTaskEventSummary,
  formatTaskIdentifier,
  isStatusCategoryClosed,
  isValidIsoDate,
  parseTaskIdentifier,
  shouldShowDueDateInRow,
  taskRestoreDeadline,
  type TaskEvent,
} from "./contract.ts";

describe("Task pure domain rules", () => {
  it("defines 5 fixed status categories and 8 default statuses with Planned as default and 6 anchors", () => {
    expect(TASK_STATUS_CATEGORIES).toEqual([
      "backlog",
      "unstarted",
      "started",
      "completed",
      "canceled",
    ]);
    expect(TASK_CATEGORY_LIST_ORDER).toEqual([
      "started",
      "unstarted",
      "backlog",
      "completed",
      "canceled",
    ]);

    expect(isStatusCategoryClosed("backlog")).toBe(false);
    expect(isStatusCategoryClosed("unstarted")).toBe(false);
    expect(isStatusCategoryClosed("started")).toBe(false);
    expect(isStatusCategoryClosed("completed")).toBe(true);
    expect(isStatusCategoryClosed("canceled")).toBe(true);

    expect(DEFAULT_TASK_STATUSES).toHaveLength(8);
    expect(
      DEFAULT_TASK_STATUSES.map((s) => ({
        id: s.id,
        name: s.name,
        category: s.category,
        anchor: s.anchor,
        isDefault: s.isDefault,
      })),
    ).toEqual([
      {
        id: "status_backlog",
        name: "Backlog",
        category: "backlog",
        anchor: null,
        isDefault: false,
      },
      {
        id: "status_planned",
        name: "Planned",
        category: "unstarted",
        anchor: null,
        isDefault: true,
      },
      {
        id: "status_in_progress",
        name: "In progress",
        category: "started",
        anchor: "in_progress",
        isDefault: false,
      },
      {
        id: "status_in_review",
        name: "In review",
        category: "started",
        anchor: "in_review",
        isDefault: false,
      },
      {
        id: "status_changes_requested",
        name: "Changes requested",
        category: "started",
        anchor: "changes_requested",
        isDefault: false,
      },
      {
        id: "status_accepted",
        name: "Accepted",
        category: "completed",
        anchor: "accepted",
        isDefault: false,
      },
      {
        id: "status_canceled",
        name: "Canceled",
        category: "canceled",
        anchor: "canceled",
        isDefault: false,
      },
      {
        id: "status_duplicate",
        name: "Duplicate",
        category: "canceled",
        anchor: "duplicate",
        isDefault: false,
      },
    ]);
    expect(DEFAULT_NEW_TASK_STATUS_ID).toBe("status_planned");
  });

  it("orders priorities from urgent to none with canonical labels", () => {
    expect(TASK_PRIORITIES).toEqual(["urgent", "high", "medium", "low", "none"]);
    expect(TASK_PRIORITY_LABELS).toEqual({
      urgent: "Urgent",
      high: "High",
      medium: "Medium",
      low: "Low",
      none: "No priority",
    });
    expect(TASK_PRIORITY_WEIGHT.urgent).toBeLessThan(TASK_PRIORITY_WEIGHT.high);
    expect(TASK_PRIORITY_WEIGHT.high).toBeLessThan(TASK_PRIORITY_WEIGHT.medium);
    expect(TASK_PRIORITY_WEIGHT.medium).toBeLessThan(TASK_PRIORITY_WEIGHT.low);
    expect(TASK_PRIORITY_WEIGHT.low).toBeLessThan(TASK_PRIORITY_WEIGHT.none);

    const unsorted = ["none", "low", "urgent", "medium", "high"] as const;
    expect([...unsorted].sort(compareTaskPriority)).toEqual([
      "urgent",
      "high",
      "medium",
      "low",
      "none",
    ]);
  });

  it("validates ISO calendar dates and classifies due dates against a 7-day window", () => {
    expect(isValidIsoDate("2026-12-11")).toBe(true);
    expect(isValidIsoDate("2024-02-29")).toBe(true);
    expect(isValidIsoDate("2026-02-29")).toBe(false);
    expect(isValidIsoDate("2026-13-01")).toBe(false);
    expect(isValidIsoDate("not-a-date")).toBe(false);

    const now = Date.UTC(2026, 11, 11, 15, 30, 0); // 2026-12-11 UTC
    expect(classifyTaskDueDate(null, now)).toBe("none");
    expect(classifyTaskDueDate("2026-12-10", now)).toBe("overdue");
    expect(classifyTaskDueDate("2026-12-11", now)).toBe("due_soon");
    expect(classifyTaskDueDate("2026-12-18", now)).toBe("due_soon");
    expect(classifyTaskDueDate("2026-12-19", now)).toBe("later");

    expect(shouldShowDueDateInRow(null, now)).toBe(false);
    expect(shouldShowDueDateInRow("2026-12-10", now)).toBe(true);
    expect(shouldShowDueDateInRow("2026-12-11", now)).toBe(true);
    expect(shouldShowDueDateInRow("2026-12-18", now)).toBe(true);
    expect(shouldShowDueDateInRow("2026-12-19", now)).toBe(false);
  });

  it("parses identifiers and formats canonical branch slugs", () => {
    expect(formatTaskIdentifier("PAY", 41)).toBe("PAY-41");
    expect(parseTaskIdentifier("PAY-41")).toEqual({ key: "PAY", number: 41 });
    expect(parseTaskIdentifier("  old-7 ")).toEqual({ key: "OLD", number: 7 });
    expect(parseTaskIdentifier("A-1")).toBeNull(); // key too short (<2)
    expect(parseTaskIdentifier("TOOLONG-1")).toBeNull(); // key too long (>5)
    expect(parseTaskIdentifier("PAY-0")).toBeNull(); // non-positive number
    expect(parseTaskIdentifier("PAY-abc")).toBeNull();

    expect(formatTaskBranchName("PAY", 41, "Fix Safari pay click!")).toBe(
      "pay-41-fix-safari-pay-click",
    );
    expect(formatTaskBranchName("PAY", 42, "  Add   multi--line   support  ")).toBe(
      "pay-42-add-multi-line-support",
    );
    // CJK-only title falls back cleanly to `<key>-<number>` without trailing hyphen.
    expect(formatTaskBranchName("PAY", 43, "修复支付按钮")).toBe("pay-43");
  });

  it("enforces role permissions for mutations, Task owners, and 30-day restoration", () => {
    expect(canMutateTasks("owner")).toBe(true);
    expect(canMutateTasks("member")).toBe(true);
    expect(canMutateTasks("guest")).toBe(false);

    expect(canBeTaskOwner("owner")).toBe(true);
    expect(canBeTaskOwner("member")).toBe(true);
    expect(canBeTaskOwner("guest")).toBe(false);
    expect(canBeTaskOwner(null)).toBe(false);

    expect(TASK_RESTORE_WINDOW_DAYS).toBe(30);
    const deletedAt = 1_700_000_000_000;
    expect(taskRestoreDeadline(deletedAt)).toBe(deletedAt + TASK_RESTORE_WINDOW_MS);

    // Deleter (member) can restore within 30 days.
    expect(
      canRestoreTask({
        actorAccountId: "mem-1",
        actorRole: "member",
        deletedBy: "mem-1",
        deletedAt,
        now: deletedAt + TASK_RESTORE_WINDOW_MS - 1,
      }),
    ).toBe(true);

    // Workspace Owner can restore any member's deleted Task within 30 days.
    expect(
      canRestoreTask({
        actorAccountId: "owner-1",
        actorRole: "owner",
        deletedBy: "mem-1",
        deletedAt,
        now: deletedAt + 1_000,
      }),
    ).toBe(true);

    // Another Member cannot restore someone else's deleted Task.
    expect(
      canRestoreTask({
        actorAccountId: "mem-2",
        actorRole: "member",
        deletedBy: "mem-1",
        deletedAt,
        now: deletedAt + 1_000,
      }),
    ).toBe(false);

    // Guest (even if formerly the deleter) cannot restore.
    expect(
      canRestoreTask({
        actorAccountId: "mem-1",
        actorRole: "guest",
        deletedBy: "mem-1",
        deletedAt,
        now: deletedAt + 1_000,
      }),
    ).toBe(false);

    // Expired after 30 days -> nobody can restore.
    expect(
      canRestoreTask({
        actorAccountId: "owner-1",
        actorRole: "owner",
        deletedBy: "owner-1",
        deletedAt,
        now: deletedAt + TASK_RESTORE_WINDOW_MS,
      }),
    ).toBe(false);
  });

  it("formats Activity events and collapses runs of more than 3 consecutive system events", () => {
    const baseEvent = (overrides: Partial<TaskEvent>): TaskEvent => ({
      id: "ev-1",
      taskId: "t-1",
      kind: "status_changed",
      actorAccountId: "acc-1",
      actorName: "Mei",
      fromValue: "status_in_progress",
      toValue: "status_accepted",
      note: null,
      createdAt: 1_700_000_000_000,
      ...overrides,
    });

    expect(
      formatTaskEventSummary(
        baseEvent({
          kind: "status_changed",
          toValue: "status_accepted",
          note: "marked accepted without review",
        }),
      ),
    ).toContain("marked accepted without review");

    expect(
      formatTaskEventSummary(
        baseEvent({
          kind: "owner_cleared",
          actorAccountId: null,
          actorName: null,
          fromValue: "acc-2",
          toValue: null,
          note: "Owner cleared: Leen left the Workspace",
        }),
      ),
    ).toBe("Owner cleared: Leen left the Workspace");

    // 3 consecutive system events do NOT collapse.
    const three = [1, 2, 3].map((i) => baseEvent({ id: `ev-${String(i)}`, createdAt: i * 1000 }));
    expect(collapseTaskTimeline(three)).toEqual(three.map((event) => ({ kind: "event", event })));

    // 5 consecutive system events collapse the earlier 3 into "Show 3 earlier events", keeping latest 2.
    const five = [1, 2, 3, 4, 5].map((i) =>
      baseEvent({ id: `ev-${String(i)}`, createdAt: i * 1000 }),
    );
    const collapsed = collapseTaskTimeline(five);
    expect(collapsed).toHaveLength(3);
    expect(collapsed[0]).toEqual({
      kind: "collapsed",
      label: "Show 3 earlier events",
      events: five.slice(0, 3),
    });
    expect(collapsed[1]).toEqual({ kind: "event", event: five[3] });
    expect(collapsed[2]).toEqual({ kind: "event", event: five[4] });
  });
});
