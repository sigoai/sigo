import { z } from "zod";

// Fixed Task status categories and default 8 statuses (Decision 0071, Decision 0073, Decision 0124).

export const TASK_STATUS_CATEGORIES: readonly [
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
] = ["backlog", "unstarted", "started", "completed", "canceled"] as const;

export const taskStatusCategorySchema: z.ZodEnum<{
  backlog: "backlog";
  unstarted: "unstarted";
  started: "started";
  completed: "completed";
  canceled: "canceled";
}> = z.enum(["backlog", "unstarted", "started", "completed", "canceled"]);
export type TaskStatusCategory = z.infer<typeof taskStatusCategorySchema>;

export const TASK_STATUS_ANCHORS: readonly [
  "in_progress",
  "in_review",
  "changes_requested",
  "accepted",
  "canceled",
  "duplicate",
] = ["in_progress", "in_review", "changes_requested", "accepted", "canceled", "duplicate"] as const;

export const taskStatusAnchorSchema: z.ZodEnum<{
  in_progress: "in_progress";
  in_review: "in_review";
  changes_requested: "changes_requested";
  accepted: "accepted";
  canceled: "canceled";
  duplicate: "duplicate";
}> = z.enum(["in_progress", "in_review", "changes_requested", "accepted", "canceled", "duplicate"]);
export type TaskStatusAnchor = z.infer<typeof taskStatusAnchorSchema>;

export const taskStatusRowSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  category: typeof taskStatusCategorySchema;
  position: z.ZodNumber;
  anchor: z.ZodNullable<typeof taskStatusAnchorSchema>;
  isDefault: z.ZodBoolean;
}> = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(64),
  category: taskStatusCategorySchema,
  position: z.number().int().min(0),
  anchor: taskStatusAnchorSchema.nullable(),
  isDefault: z.boolean(),
});
export type TaskStatusRow = z.infer<typeof taskStatusRowSchema>;

/** Display order of categories in the Task list view (Decision 0073). */
export const TASK_CATEGORY_LIST_ORDER: readonly TaskStatusCategory[] = [
  "started",
  "unstarted",
  "backlog",
  "completed",
  "canceled",
] as const;

/** Human-readable category headings for grouped Task lists. */
export const TASK_CATEGORY_LABELS: Readonly<Record<TaskStatusCategory, string>> = {
  started: "Started",
  unstarted: "Unstarted",
  backlog: "Backlog",
  completed: "Completed",
  canceled: "Canceled",
};

/** Default status ID assigned to newly created Tasks (`Planned`, Decision 0071). */
export const DEFAULT_NEW_TASK_STATUS_ID = "status_planned";

/** The 8 default Workspace statuses seeded on Workspace initialization (Decision 0071). */
export const DEFAULT_TASK_STATUSES: readonly TaskStatusRow[] = [
  {
    id: "status_backlog",
    name: "Backlog",
    category: "backlog",
    position: 0,
    anchor: null,
    isDefault: false,
  },
  {
    id: "status_planned",
    name: "Planned",
    category: "unstarted",
    position: 0,
    anchor: null,
    isDefault: true,
  },
  {
    id: "status_in_progress",
    name: "In progress",
    category: "started",
    position: 0,
    anchor: "in_progress",
    isDefault: false,
  },
  {
    id: "status_in_review",
    name: "In review",
    category: "started",
    position: 1,
    anchor: "in_review",
    isDefault: false,
  },
  {
    id: "status_changes_requested",
    name: "Changes requested",
    category: "started",
    position: 2,
    anchor: "changes_requested",
    isDefault: false,
  },
  {
    id: "status_accepted",
    name: "Accepted",
    category: "completed",
    position: 0,
    anchor: "accepted",
    isDefault: false,
  },
  {
    id: "status_canceled",
    name: "Canceled",
    category: "canceled",
    position: 0,
    anchor: "canceled",
    isDefault: false,
  },
  {
    id: "status_duplicate",
    name: "Duplicate",
    category: "canceled",
    position: 1,
    anchor: "duplicate",
    isDefault: false,
  },
] as const;

/** Returns true when a status category represents closed work (`completed` or `canceled`). */
export function isStatusCategoryClosed(category: TaskStatusCategory): boolean {
  return category === "completed" || category === "canceled";
}

/** Returns true when a category group defaults to folded in the Task list (Decision 0073). */
export function isStatusCategoryDefaultFolded(category: TaskStatusCategory): boolean {
  return isStatusCategoryClosed(category);
}
