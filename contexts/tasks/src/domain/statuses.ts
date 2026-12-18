import { z } from "zod";

import { TASK_LABEL_COLORS, type TaskLabelColor } from "../contract/task-labels.ts";
import { taskLabelNameKey } from "./task-labels.ts";

// Fixed Task status categories, Workspace status vocabulary, roles, and the default 8 statuses
// (ADR-0088, Design Decision 0154).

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

export const TASK_STATUS_ROLES: readonly [
  "new_task",
  "work_started",
  "review_requested",
  "changes_requested",
  "accepted",
  "canceled",
  "duplicate",
] = [
  "new_task",
  "work_started",
  "review_requested",
  "changes_requested",
  "accepted",
  "canceled",
  "duplicate",
] as const;

export type TaskStatusRole = (typeof TASK_STATUS_ROLES)[number];

export const taskStatusRoleSchema: z.ZodType<TaskStatusRole> = z.enum(TASK_STATUS_ROLES);

export const TASK_STATUS_COLORS: typeof TASK_LABEL_COLORS = TASK_LABEL_COLORS;
export type TaskStatusColor = TaskLabelColor;
export const taskStatusColorSchema: z.ZodType<TaskStatusColor> = z.enum(TASK_LABEL_COLORS);

export const TASK_STATUS_NAME_LIMIT = 50;
export const TASK_STATUS_DESCRIPTION_LIMIT = 255;
export const WORKSPACE_TASK_STATUS_LIMIT = 50;

export const TASK_STATUS_ROLE_CATEGORIES: Readonly<
  Record<TaskStatusRole, readonly TaskStatusCategory[]>
> = {
  new_task: ["backlog", "unstarted"],
  work_started: ["started"],
  review_requested: ["started"],
  changes_requested: ["started"],
  accepted: ["completed"],
  canceled: ["canceled"],
  duplicate: ["canceled"],
};

export function isTaskStatusRoleAllowedInCategory(
  role: TaskStatusRole,
  category: TaskStatusCategory,
): boolean {
  return TASK_STATUS_ROLE_CATEGORIES[role].includes(category);
}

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

const LEGACY_ANCHOR_ROLES: Readonly<Record<TaskStatusAnchor, TaskStatusRole>> = {
  in_progress: "work_started",
  in_review: "review_requested",
  changes_requested: "changes_requested",
  accepted: "accepted",
  canceled: "canceled",
  duplicate: "duplicate",
};

export const LEGACY_ANCHOR_STATUS_COLORS: Readonly<
  Record<TaskStatusAnchor | "default", TaskStatusColor>
> = {
  default: "label-gray",
  in_progress: "label-yellow",
  in_review: "label-blue",
  changes_requested: "label-red",
  accepted: "label-green",
  canceled: "label-gray",
  duplicate: "label-gray",
};

export function defaultTaskStatusColor(anchor: TaskStatusAnchor | null): TaskStatusColor {
  return anchor === null
    ? LEGACY_ANCHOR_STATUS_COLORS.default
    : LEGACY_ANCHOR_STATUS_COLORS[anchor];
}

export function taskStatusNameKey(name: string): string {
  return taskLabelNameKey(name);
}

export function taskStatusRolesFromLegacy(
  anchor: TaskStatusAnchor | null,
  isDefault: boolean,
): TaskStatusRole[] {
  const roles = new Set<TaskStatusRole>();
  if (isDefault) roles.add("new_task");
  if (anchor !== null) roles.add(LEGACY_ANCHOR_ROLES[anchor]);
  return TASK_STATUS_ROLES.filter((role) => roles.has(role));
}

export function sortTaskStatusRoles(roles: Iterable<TaskStatusRole>): TaskStatusRole[] {
  const present = new Set(roles);
  return TASK_STATUS_ROLES.filter((role) => present.has(role));
}

export function taskStatusAnchorFromRoles(
  roles: readonly TaskStatusRole[],
): TaskStatusAnchor | null {
  for (const anchor of TASK_STATUS_ANCHORS) {
    const role = LEGACY_ANCHOR_ROLES[anchor];
    if (roles.includes(role)) return anchor;
  }
  return null;
}

export function taskStatusIsDefaultFromRoles(roles: readonly TaskStatusRole[]): boolean {
  return roles.includes("new_task");
}

const taskStatusIdSchema: z.ZodString = z.string().min(1).max(64);
const taskStatusNameSchema: z.ZodString = z
  .string()
  .trim()
  .min(1, "Enter a status name.")
  .refine(
    (name) => Array.from(name).length <= TASK_STATUS_NAME_LIMIT,
    "A status name can have up to 50 characters.",
  );
const taskStatusDescriptionSchema: z.ZodString = z
  .string()
  .refine(
    (description) => Array.from(description).length <= TASK_STATUS_DESCRIPTION_LIMIT,
    "A status description can have up to 255 characters.",
  );

export const taskStatusRowSchema: z.ZodType<{
  id: string;
  name: string;
  nameKey: string;
  description: string;
  color: TaskStatusColor;
  category: TaskStatusCategory;
  position: number;
  roles: TaskStatusRole[];
  mergedIntoId: string | null;
  deletedAt: number | null;
  anchor: TaskStatusAnchor | null;
  isDefault: boolean;
  createdBy: string;
  updatedBy: string;
  createdAt: number;
  updatedAt: number;
}> = z.object({
  id: taskStatusIdSchema,
  name: taskStatusNameSchema,
  nameKey: z.string().min(1),
  description: taskStatusDescriptionSchema,
  color: taskStatusColorSchema,
  category: taskStatusCategorySchema,
  position: z.number().int().min(0),
  roles: z.array(taskStatusRoleSchema),
  mergedIntoId: taskStatusIdSchema.nullable(),
  deletedAt: z.number().int().nullable(),
  anchor: taskStatusAnchorSchema.nullable(),
  isDefault: z.boolean(),
  createdBy: z.string().default(""),
  updatedBy: z.string().default(""),
  createdAt: z.number().int().default(0),
  updatedAt: z.number().int().default(0),
});
export type TaskStatusRow = z.infer<typeof taskStatusRowSchema>;

export interface TaskStatusReference {
  readonly id: string;
  readonly mergedIntoId: string | null;
  readonly deletedAt: number | null;
}

/** Follows `mergedIntoId` from a stored status reference to a live, non-merged status. */
export function resolveTaskStatus<T extends TaskStatusReference>(
  statusId: string,
  statuses: ReadonlyMap<string, T>,
): T | undefined {
  const visited = new Set<string>();
  let current = statuses.get(statusId);
  while (current && !visited.has(current.id)) {
    if (current.deletedAt === null && current.mergedIntoId === null) return current;
    if (current.mergedIntoId === null) return undefined;
    visited.add(current.id);
    current = statuses.get(current.mergedIntoId);
  }
  return undefined;
}

/** Finds the live status holding a role, following delete-merge aliases when present. */
export function findTaskStatusByRole(
  statuses: Iterable<TaskStatusRow>,
  role: TaskStatusRole,
): TaskStatusRow | undefined {
  const statusById = new Map<string, TaskStatusRow>();
  for (const status of statuses) statusById.set(status.id, status);
  for (const status of statusById.values()) {
    if (!status.roles.includes(role)) continue;
    return resolveTaskStatus(status.id, statusById);
  }
  return undefined;
}

/** Started status pies grow evenly from one quarter (first) to three quarters (last). */
export function taskStatusPieFraction(
  status: Pick<TaskStatusRow, "id" | "category" | "position">,
  statuses: readonly Pick<
    TaskStatusRow,
    "id" | "category" | "position" | "mergedIntoId" | "deletedAt"
  >[],
): number {
  if (status.category === "completed" || status.category === "canceled") return 1;
  if (status.category !== "started") return 0;
  const started = statuses
    .filter(
      (entry) =>
        entry.category === "started" && entry.deletedAt === null && entry.mergedIntoId === null,
    )
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  if (started.length <= 1) return 0.5;
  const index = started.findIndex((entry) => entry.id === status.id);
  if (index < 0) return 0.5;
  return 0.25 + (0.5 * index) / (started.length - 1);
}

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

function defaultStatus(input: {
  readonly id: string;
  readonly name: string;
  readonly nameKey: string;
  readonly description?: string;
  readonly color: TaskStatusColor;
  readonly category: TaskStatusCategory;
  readonly position: number;
  readonly roles: readonly TaskStatusRole[];
}): TaskStatusRow {
  return {
    id: input.id,
    name: input.name,
    nameKey: input.nameKey,
    description: input.description ?? "",
    color: input.color,
    category: input.category,
    position: input.position,
    roles: [...input.roles],
    mergedIntoId: null,
    deletedAt: null,
    anchor: taskStatusAnchorFromRoles(input.roles),
    isDefault: taskStatusIsDefaultFromRoles(input.roles),
    createdBy: "",
    updatedBy: "",
    createdAt: 0,
    updatedAt: 0,
  };
}

/** The 8 default Workspace statuses with default roles and colors (ADR-0088, Decision 0154). */
export const DEFAULT_TASK_STATUSES: readonly TaskStatusRow[] = [
  defaultStatus({
    id: "status_backlog",
    name: "Backlog",
    nameKey: "backlog",
    color: "label-gray",
    category: "backlog",
    position: 0,
    roles: [],
  }),
  defaultStatus({
    id: "status_planned",
    name: "Planned",
    nameKey: "planned",
    color: "label-gray",
    category: "unstarted",
    position: 0,
    roles: ["new_task"],
  }),
  defaultStatus({
    id: "status_in_progress",
    name: "In progress",
    nameKey: "in progress",
    color: "label-yellow",
    category: "started",
    position: 0,
    roles: ["work_started"],
  }),
  defaultStatus({
    id: "status_in_review",
    name: "In review",
    nameKey: "in review",
    color: "label-blue",
    category: "started",
    position: 1,
    roles: ["review_requested"],
  }),
  defaultStatus({
    id: "status_changes_requested",
    name: "Changes requested",
    nameKey: "changes requested",
    color: "label-red",
    category: "started",
    position: 2,
    roles: ["changes_requested"],
  }),
  defaultStatus({
    id: "status_accepted",
    name: "Accepted",
    nameKey: "accepted",
    color: "label-green",
    category: "completed",
    position: 0,
    roles: ["accepted"],
  }),
  defaultStatus({
    id: "status_canceled",
    name: "Canceled",
    nameKey: "canceled",
    color: "label-gray",
    category: "canceled",
    position: 0,
    roles: ["canceled"],
  }),
  defaultStatus({
    id: "status_duplicate",
    name: "Duplicate",
    nameKey: "duplicate",
    color: "label-gray",
    category: "canceled",
    position: 1,
    roles: ["duplicate"],
  }),
] as const;

/** Returns true when a status category represents closed work (`completed` or `canceled`). */
export function isStatusCategoryClosed(category: TaskStatusCategory): boolean {
  return category === "completed" || category === "canceled";
}

/** Returns true when a category group defaults to folded in the Task list (Decision 0073). */
export function isStatusCategoryDefaultFolded(category: TaskStatusCategory): boolean {
  return isStatusCategoryClosed(category);
}
