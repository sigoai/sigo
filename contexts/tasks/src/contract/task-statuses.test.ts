import { describe, expect, it } from "vitest";

import resolutionFixture from "../../fixtures/resolve-task-statuses.json";
import {
  DEFAULT_TASK_STATUSES,
  TASK_STATUS_ROLES,
  canMergeTaskStatus,
  isStatusCategoryOpen,
  resolveTaskStatus,
  taskStatusDeleteTargets,
  taskStatusNameKey,
  taskStatusRowSchema,
  type TaskStatusRow,
} from "../contract.ts";

describe("Task statuses", () => {
  it("parses status rows with the new model fields and resolves live, merged, and invalid ids", () => {
    const statuses = new Map<string, TaskStatusRow>();
    for (const raw of resolutionFixture.statuses) {
      const status = taskStatusRowSchema.parse(raw);
      statuses.set(status.id, status);
      expect(status.nameKey).toBe(taskStatusNameKey(status.name));
      expect(new Set(status.roles).size).toBe(status.roles.length);
    }
    for (const { statusId, resolvedId } of resolutionFixture.cases) {
      expect(resolveTaskStatus(statusId, statuses)?.id ?? null).toEqual(resolvedId);
    }
  });

  it("shares open-category, merge compatibility, and delete target rules", () => {
    expect(isStatusCategoryOpen("backlog")).toBe(true);
    expect(isStatusCategoryOpen("unstarted")).toBe(true);
    expect(isStatusCategoryOpen("started")).toBe(true);
    expect(isStatusCategoryOpen("completed")).toBe(false);
    expect(isStatusCategoryOpen("canceled")).toBe(false);

    const byId = new Map(DEFAULT_TASK_STATUSES.map((status) => [status.id, status]));
    const source = byId.get("status_in_review")!;
    const accepted = byId.get("status_accepted")!;
    const canceled = byId.get("status_canceled")!;
    const duplicate = byId.get("status_duplicate")!;
    const backlog = byId.get("status_backlog")!;
    const inProgress = byId.get("status_in_progress")!;
    expect(canMergeTaskStatus(backlog, inProgress)).toBe(true);
    expect(canMergeTaskStatus(backlog, accepted)).toBe(false);
    expect(canMergeTaskStatus(source, backlog)).toBe(false);
    expect(canMergeTaskStatus(source, inProgress)).toBe(true);
    expect(canMergeTaskStatus(source, accepted)).toBe(false);
    expect(canMergeTaskStatus(accepted, canceled)).toBe(false);
    expect(canMergeTaskStatus(canceled, duplicate)).toBe(true);
    expect(canMergeTaskStatus(source, { ...source })).toBe(false);
    expect(taskStatusDeleteTargets(source, DEFAULT_TASK_STATUSES).map(({ id }) => id)).toEqual([
      "status_in_progress",
      "status_changes_requested",
    ]);
  });

  it("normalizes status names like label names and exposes ordered roles", () => {
    expect(taskStatusNameKey("  Ｉｎ　 Progress  ")).toBe("in progress");
    expect(TASK_STATUS_ROLES).toEqual([
      "new_task",
      "work_started",
      "review_requested",
      "changes_requested",
      "accepted",
      "canceled",
      "duplicate",
    ]);
  });
});
