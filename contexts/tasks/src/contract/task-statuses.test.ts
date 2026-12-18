import { describe, expect, it } from "vitest";

import resolutionFixture from "../../fixtures/resolve-task-statuses.json";
import {
  TASK_STATUS_ROLES,
  resolveTaskStatus,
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
