import { compareManualTaskOrder } from "../contract/task-manual-order.ts";
import type { TaskRow } from "../contract/tasks.ts";
import { TASK_PRIORITY_WEIGHT } from "./priority.ts";

export type TaskOrdering = "manual" | "priority" | "dueDate" | "updated" | "created";

function compareTasksByPriority(a: TaskRow, b: TaskRow): number {
  const weightDiff = TASK_PRIORITY_WEIGHT[a.priority] - TASK_PRIORITY_WEIGHT[b.priority];
  if (weightDiff !== 0) return weightDiff;
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  const numA = a.number ?? Number.MAX_SAFE_INTEGER;
  const numB = b.number ?? Number.MAX_SAFE_INTEGER;
  return numB - numA;
}

export function compareTasksByOrdering(a: TaskRow, b: TaskRow, ordering: TaskOrdering): number {
  switch (ordering) {
    case "manual":
      return compareManualTaskOrder(a, b);
    case "dueDate": {
      const aDue = a.dueDate ?? "9999-99-99";
      const bDue = b.dueDate ?? "9999-99-99";
      return (aDue < bDue ? -1 : Number(aDue !== bDue)) || compareTasksByPriority(a, b);
    }
    case "updated":
      return b.updatedAt - a.updatedAt || compareTasksByPriority(a, b);
    case "created":
      return b.createdAt - a.createdAt || compareTasksByPriority(a, b);
    case "priority":
      return compareTasksByPriority(a, b);
  }
}
