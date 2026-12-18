import {
  DEFAULT_TASK_STATUSES,
  TASK_STATUS_COLORS,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { describe, expect, it } from "vitest";

import { summarizeTaskStatusFilter } from "./task-list-filters.ts";

describe("summarizeTaskStatusFilter", () => {
  const nextUp: TaskStatusRow = {
    id: "status_next_up",
    name: "Next up",
    nameKey: "next up",
    description: "",
    color: TASK_STATUS_COLORS[0],
    category: "unstarted",
    position: 1,
    roles: [],
    mergedIntoId: null,
    deletedAt: null,
    createdBy: "",
    updatedBy: "",
    createdAt: 0,
    updatedAt: 0,
  };
  const statuses = [...DEFAULT_TASK_STATUSES, nextUp];

  it("names a fully selected category once and keeps partial statuses by name", () => {
    const started = ["status_in_progress", "status_in_review", "status_changes_requested"];
    expect(
      summarizeTaskStatusFilter([...started, "status_next_up"], statuses).map(({ key, name }) => ({
        key,
        name,
      })),
    ).toEqual([
      { key: "category:started", name: "Started" },
      { key: "status:status_next_up", name: "Next up" },
    ]);
    expect(
      summarizeTaskStatusFilter(["status_planned", "status_in_progress"], statuses).map(
        ({ name }) => name,
      ),
    ).toEqual(["Planned", "In progress"]);
    expect(summarizeTaskStatusFilter(undefined, statuses)).toEqual([]);
  });

  it("resolves merged status ids to the live target", () => {
    const merged = DEFAULT_TASK_STATUSES.map((status) =>
      status.id === "status_in_progress"
        ? Object.assign({}, status, { mergedIntoId: "status_in_review", deletedAt: 10 })
        : status,
    );
    const summary = summarizeTaskStatusFilter(["status_in_progress"], merged);
    expect(summary.map(({ name }) => name)).toEqual(["In review"]);
  });
});
