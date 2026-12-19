import {
  TASK_CATEGORY_LABELS,
  TASK_STATUS_ROLE_LABELS,
  canMergeTaskStatus,
  isStatusCategoryOpen,
  isTaskStatusRoleAllowedInCategory,
  sortTaskStatusRoles,
  taskStatusDeleteTargets,
  type TaskStatusCategory,
  type TaskStatusRow,
} from "@sigo/tasks/contract";

// Pure choices for deleting a status: which live statuses can receive it, why a role narrows
// the choice, and the reason Delete... is unavailable when nothing can take its place
// (ADR-0088, Design Decision 0154).

export { canMergeTaskStatus };

export function statusDeleteTargets(
  source: TaskStatusRow,
  statuses: readonly TaskStatusRow[],
): TaskStatusRow[] {
  return taskStatusDeleteTargets(source, statuses);
}

/** Message under Delete... and its tooltip when no live status can receive this one. */
export function statusDeleteBlockedReason(
  source: TaskStatusRow,
  statuses: readonly TaskStatusRow[],
  taskCount: number,
): string | undefined {
  if (taskCount === 0 && source.roles.length === 0) return undefined;
  if (statusDeleteTargets(source, statuses).length > 0) return undefined;
  return `${source.name} is the only ${TASK_CATEGORY_LABELS[source.category]} status. Add another before deleting it.`;
}

function joinList(items: readonly string[], conjunction: string): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0] ?? ""} ${conjunction} ${items[1] ?? ""}`;
  return `${items.slice(0, -1).join(", ")}, ${conjunction} ${items.at(-1) ?? ""}`;
}

/** Why a role leaves statuses out of the delete picker, when it narrows the open/closed rule. */
export function statusDeleteWhy(source: TaskStatusRow): string | undefined {
  const roles = sortTaskStatusRoles(source.roles);
  if (roles.length === 0) return undefined;
  const baseAllowed: readonly TaskStatusCategory[] = isStatusCategoryOpen(source.category)
    ? ["backlog", "unstarted", "started"]
    : [source.category];
  const allowed = baseAllowed.filter((category) =>
    roles.every((role) => isTaskStatusRoleAllowedInCategory(role, category)),
  );
  if (allowed.length === baseAllowed.length || allowed.length === 0) return undefined;
  const roleText = joinList(
    roles.map((role) => TASK_STATUS_ROLE_LABELS[role]),
    "and",
  );
  const categoryText = joinList(
    allowed.map((category) => TASK_CATEGORY_LABELS[category]),
    "or",
  );
  return `It holds ${roleText}, so it can only go to a ${categoryText} status.`;
}
