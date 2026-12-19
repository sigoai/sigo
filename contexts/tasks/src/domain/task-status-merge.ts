import {
  isCanonicalTaskStatus,
  isStatusCategoryOpen,
  isTaskStatusRoleAllowedInCategory,
  type TaskStatusCategory,
  type TaskStatusRow,
} from "./statuses.ts";

/** Open statuses merge into any open status; closed statuses merge only within their category. */
export function areTaskStatusCategoriesMergeCompatible(
  source: TaskStatusCategory,
  target: TaskStatusCategory,
): boolean {
  return isStatusCategoryOpen(source) ? isStatusCategoryOpen(target) : source === target;
}

/** Whether `source` may merge into `target`, ignoring merge-chain cycles between other statuses. */
export function canMergeTaskStatus(
  source: Pick<TaskStatusRow, "id" | "category" | "roles">,
  target: Pick<TaskStatusRow, "id" | "category" | "roles" | "mergedIntoId" | "deletedAt">,
): boolean {
  if (source.id === target.id || !isCanonicalTaskStatus(target)) return false;
  if (!areTaskStatusCategoriesMergeCompatible(source.category, target.category)) return false;
  return source.roles.every((role) => isTaskStatusRoleAllowedInCategory(role, target.category));
}

/** Live statuses that can receive a deleted status, in settings order. */
export function taskStatusDeleteTargets(
  source: TaskStatusRow,
  statuses: readonly TaskStatusRow[],
): TaskStatusRow[] {
  return statuses.filter(
    (target) => isCanonicalTaskStatus(target) && canMergeTaskStatus(source, target),
  );
}
