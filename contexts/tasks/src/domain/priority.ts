import { z } from "zod";

// Task priority levels, labels, and sort weights (Decision 0072).

export const TASK_PRIORITIES: readonly ["urgent", "high", "medium", "low", "none"] = [
  "urgent",
  "high",
  "medium",
  "low",
  "none",
] as const;

export const taskPrioritySchema: z.ZodEnum<{
  urgent: "urgent";
  high: "high";
  medium: "medium";
  low: "low";
  none: "none";
}> = z.enum(["urgent", "high", "medium", "low", "none"]);
export type TaskPriority = z.infer<typeof taskPrioritySchema>;

export const TASK_PRIORITY_WEIGHT: Readonly<Record<TaskPriority, number>> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
  none: 4,
};

export const TASK_PRIORITY_LABELS: Readonly<Record<TaskPriority, string>> = {
  urgent: "Urgent",
  high: "High",
  medium: "Medium",
  low: "Low",
  none: "No priority",
};

/** Ascending comparator ordering urgent first and no priority last. */
export function compareTaskPriority(a: TaskPriority, b: TaskPriority): number {
  return TASK_PRIORITY_WEIGHT[a] - TASK_PRIORITY_WEIGHT[b];
}
