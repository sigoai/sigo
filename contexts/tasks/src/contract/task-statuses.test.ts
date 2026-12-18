import { describe, expect, it } from "vitest";

import resolutionFixture from "../../fixtures/resolve-task-statuses.json";
import {
  TASK_STATUS_ROLES,
  resolveTaskStatus,
  taskStatusAnchorFromRoles,
  taskStatusNameKey,
  taskStatusRowSchema,
  taskStatusRolesFromLegacy,
  type TaskStatusRow,
} from "../contract.ts";

describe("Task statuses", () => {
  it("parses status rows with the new model fields and resolves live, merged, and invalid ids", () => {
    const statuses = new Map<string, TaskStatusRow>();
    for (const raw of resolutionFixture.statuses) {
      const status = taskStatusRowSchema.parse(raw);
      statuses.set(status.id, status);
      expect(status.anchor).toBe(taskStatusAnchorFromRoles(status.roles));
      expect(status.isDefault).toBe(status.roles.includes("new_task"));
    }
    for (const { statusId, resolvedId } of resolutionFixture.cases) {
      expect(resolveTaskStatus(statusId, statuses)?.id ?? null).toEqual(resolvedId);
    }
  });

  it("normalizes status names like label names and maps legacy anchors to roles", () => {
    expect(taskStatusNameKey("  Ｉｎ　 Progress  ")).toBe("in progress");
    expect(taskStatusRolesFromLegacy("in_progress", false)).toEqual(["work_started"]);
    expect(taskStatusRolesFromLegacy("in_review", false)).toEqual(["review_requested"]);
    expect(taskStatusRolesFromLegacy("accepted", false)).toEqual(["accepted"]);
    expect(taskStatusRolesFromLegacy(null, true)).toEqual(["new_task"]);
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
