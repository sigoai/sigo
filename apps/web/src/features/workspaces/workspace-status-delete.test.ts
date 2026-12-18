import { DEFAULT_TASK_STATUSES, type TaskStatusRow } from "@sigo/tasks/contract";
import { describe, expect, it } from "vitest";

import {
  statusDeleteBlockedReason,
  statusDeleteTargets,
  statusDeleteWhy,
} from "./workspace-status-delete.ts";

function status(id: string, patch: Partial<TaskStatusRow> = {}): TaskStatusRow {
  const base =
    DEFAULT_TASK_STATUSES.find((row) => row.id === id) ??
    DEFAULT_TASK_STATUSES.find((row) => row.category === (patch.category ?? "started"));
  if (!base) throw new Error(`Unknown default status ${id}`);
  return { ...base, ...patch };
}

const LIVES = DEFAULT_TASK_STATUSES;

describe("Workspace status delete choices", () => {
  it("offers only live statuses that keep open/closed consistency and hold every role", () => {
    const staging = status("status_staging", {
      id: "status_staging",
      name: "Staging",
      category: "started",
      position: 3,
      roles: [],
    });
    const statuses = [...LIVES, staging];
    const names = (source: TaskStatusRow) =>
      statusDeleteTargets(source, statuses).map((target) => target.name);
    expect(names(staging)).toEqual([
      "Backlog",
      "Planned",
      "In progress",
      "In review",
      "Changes requested",
    ]);
    expect(names(status("status_in_review"))).toEqual([
      "In progress",
      "Changes requested",
      "Staging",
    ]);
    expect(names(status("status_accepted"))).toEqual([]);
    expect(names(status("status_canceled"))).toEqual(["Duplicate"]);
    expect(names(status("status_planned"))).toEqual(["Backlog"]);
  });

  it("names the last Completed status when nothing can receive it, but allows direct delete", () => {
    const accepted = status("status_accepted");
    expect(statusDeleteBlockedReason(accepted, LIVES, 12)).toBe(
      "Accepted is the only Completed status. Add another before deleting it.",
    );
    expect(statusDeleteBlockedReason(accepted, LIVES, 0)).toBe(
      "Accepted is the only Completed status. Add another before deleting it.",
    );
    const empty = status("status_empty", {
      id: "status_empty",
      name: "Empty",
      category: "started",
      position: 4,
      roles: [],
    });
    expect(statusDeleteBlockedReason(empty, [empty], 0)).toBeUndefined();
    const staging = status("status_staging", {
      id: "status_staging",
      name: "Staging",
      category: "started",
      position: 3,
      roles: [],
    });
    expect(statusDeleteBlockedReason(staging, [...LIVES, staging], 4)).toBeUndefined();
  });

  it("explains why a role narrows the delete picker", () => {
    expect(statusDeleteWhy(status("status_in_review"))).toBe(
      "It holds Review requests, so it can only go to a Started status.",
    );
    expect(statusDeleteWhy(status("status_planned"))).toBe(
      "It holds New Tasks, so it can only go to a Backlog or Unstarted status.",
    );
    expect(statusDeleteWhy(status("status_accepted"))).toBeUndefined();
    const staging = status("status_staging", {
      id: "status_staging",
      name: "Staging",
      category: "started",
      position: 3,
      roles: [],
    });
    expect(statusDeleteWhy(staging)).toBeUndefined();
  });
});
