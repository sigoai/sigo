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

/** Quiet role names shown on Workspace status rows and in role notices. */
export const TASK_STATUS_ROLE_LABELS: Readonly<Record<TaskStatusRole, string>> = {
  new_task: "New Tasks",
  work_started: "Delegated work",
  review_requested: "Review requests",
  changes_requested: "Change requests",
  accepted: "Accepted work",
  canceled: "Canceled Tasks",
  duplicate: "Duplicates",
};

/** Row labels of the `Sigo moves Tasks` section (Design Decision 0154). */
export const TASK_STATUS_ROLE_ROW_LABELS: Readonly<Record<TaskStatusRole, string>> = {
  new_task: "New Tasks start in",
  work_started: "When a Bot starts work",
  review_requested: "When review is requested",
  changes_requested: "When changes are requested",
  accepted: "When work is accepted",
  canceled: "When a Task is canceled",
  duplicate: "When a Task is a duplicate",
};

/** What each role picker offers, named under its row before the picker opens. */
export const TASK_STATUS_ROLE_ALLOWED_TEXT: Readonly<Record<TaskStatusRole, string>> = {
  new_task: "Any Backlog or Unstarted status",
  work_started: "Any Started status",
  review_requested: "Any Started status",
  changes_requested: "Any Started status",
  accepted: "Any Completed status",
  canceled: "Any Canceled status",
  duplicate: "Any Canceled status",
};

/** Why a role picker leaves out the statuses its allowed categories exclude. */
export const TASK_STATUS_ROLE_WHY: Readonly<Record<TaskStatusRole, string>> = {
  new_task: "New Tasks can only start in a Backlog or Unstarted status.",
  work_started: "Delegated work can only go to a Started status.",
  review_requested: "Review requests can only go to a Started status.",
  changes_requested: "Change requests can only go to a Started status.",
  accepted: "Accepted work can only go to a Completed status.",
  canceled: "Canceled Tasks can only go to a Canceled status.",
  duplicate: "Duplicates can only go to a Canceled status.",
};

export function taskStatusNameKey(name: string): string {
  return taskLabelNameKey(name);
}

export function sortTaskStatusRoles(roles: Iterable<TaskStatusRole>): TaskStatusRole[] {
  const present = new Set(roles);
  return TASK_STATUS_ROLES.filter((role) => present.has(role));
}

const taskStatusIdSchema: z.ZodString = z.string().min(1).max(64);
export const taskStatusNameSchema: z.ZodString = z
  .string()
  .trim()
  .min(1, "Enter a status name.")
  .refine(
    (name) => Array.from(name).length <= TASK_STATUS_NAME_LIMIT,
    "A status name can have up to 50 characters.",
  );
export const taskStatusDescriptionSchema: z.ZodString = z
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
  createdBy: z.string().default(""),
  updatedBy: z.string().default(""),
  createdAt: z.number().int().default(0),
  updatedAt: z.number().int().default(0),
});
export type TaskStatusRow = z.infer<typeof taskStatusRowSchema>;

/** True for a live status row: neither deleted nor merged into another status. */
export function isCanonicalTaskStatus(
  status: Pick<TaskStatusRow, "mergedIntoId" | "deletedAt">,
): boolean {
  return status.mergedIntoId === null && status.deletedAt === null;
}

/** Picks the least-used label color token among live statuses, in canonical palette order. */
export function leastUsedTaskStatusColor(
  statuses: Iterable<Pick<TaskStatusRow, "color" | "mergedIntoId" | "deletedAt">>,
): TaskStatusColor {
  const counts = new Map<TaskStatusColor, number>();
  for (const status of statuses) {
    if (isCanonicalTaskStatus(status))
      counts.set(status.color, (counts.get(status.color) ?? 0) + 1);
  }
  return TASK_STATUS_COLORS.reduce((least, color) =>
    (counts.get(color) ?? 0) < (counts.get(least) ?? 0) ? color : least,
  );
}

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

/** Resolves selected status filter ids through deleted-status merge chains. */
export function resolveTaskStatusFilterSet(
  statusIds: readonly string[] | undefined,
  statusById: ReadonlyMap<string, TaskStatusRow>,
): ReadonlySet<string> | null {
  if (!statusIds?.length) return null;
  return new Set(statusIds.map((id) => resolveTaskStatus(id, statusById)?.id ?? id));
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

/** Returns true when a status category represents open work (`backlog`, `unstarted`, `started`). */
export function isStatusCategoryOpen(category: TaskStatusCategory): boolean {
  return category === "backlog" || category === "unstarted" || category === "started";
}

/** Returns true when a status category represents closed work (`completed` or `canceled`). */
export function isStatusCategoryClosed(category: TaskStatusCategory): boolean {
  return category === "completed" || category === "canceled";
}

/** Returns true when a category group defaults to folded in the Task list (Decision 0073). */
export function isStatusCategoryDefaultFolded(category: TaskStatusCategory): boolean {
  return isStatusCategoryClosed(category);
}

/** Settings-page order inside one category: lower position first, then id. */
export function compareTaskStatusSettingsOrder(
  left: Pick<TaskStatusRow, "id" | "position">,
  right: Pick<TaskStatusRow, "id" | "position">,
): number {
  return left.position - right.position || left.id.localeCompare(right.id);
}

/**
 * Live statuses in Task list order (Decision 0154): open categories Started, Unstarted, Backlog
 * from their last settings status to their first, then Completed and Canceled in settings order.
 */
export function orderTaskStatusesForList(
  statuses: readonly TaskStatusRow[],
): readonly TaskStatusRow[] {
  const live = statuses.filter(isCanonicalTaskStatus).toSorted(compareTaskStatusSettingsOrder);
  return TASK_CATEGORY_LIST_ORDER.flatMap((category) => {
    const rows = live.filter((status) => status.category === category);
    return isStatusCategoryClosed(category) ? rows : rows.toReversed();
  });
}

/** Stand-in group status for a Task whose stored status id is temporarily missing from the replica. */
export function fallbackTaskStatus(statusId: string): TaskStatusRow {
  return {
    id: statusId,
    name: TASK_CATEGORY_LABELS.unstarted,
    nameKey: TASK_CATEGORY_LABELS.unstarted.toLowerCase(),
    description: "",
    color: "label-gray",
    category: "unstarted",
    position: Number.MAX_SAFE_INTEGER,
    roles: [],
    mergedIntoId: null,
    deletedAt: null,
    createdBy: "",
    updatedBy: "",
    createdAt: 0,
    updatedAt: 0,
  };
}

/**
 * Live statuses in Kanban column order (Decision 0154): Backlog through Canceled as in settings,
 * left to right (category order, then settings position inside each category).
 */
export function orderTaskStatusesForBoard(
  statuses: readonly TaskStatusRow[],
): readonly TaskStatusRow[] {
  const live = statuses.filter(isCanonicalTaskStatus).toSorted(compareTaskStatusSettingsOrder);
  return TASK_STATUS_CATEGORIES.flatMap((category) =>
    live.filter((status) => status.category === category),
  );
}
