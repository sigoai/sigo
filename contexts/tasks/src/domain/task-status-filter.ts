import type { TaskListFilters } from "./query.ts";
import { isCanonicalTaskStatus, resolveTaskStatus, type TaskStatusRow } from "./statuses.ts";

/** Live statuses the filter asks for: the named ones and every status of the named categories. */
export function taskStatusFilterIds(
  filters: TaskListFilters | undefined,
  statuses: readonly TaskStatusRow[],
): readonly string[] | undefined {
  const { statusIds, categories } = filters ?? {};
  if (!categories?.length) return statusIds;
  const named = new Set(categories);
  return [
    ...statuses
      .filter((status) => isCanonicalTaskStatus(status) && named.has(status.category))
      .map(({ id }) => id),
    ...(statusIds ?? []),
  ];
}

/**
 * The filter for the picked statuses. A category picked in full is kept as the category, so a status
 * added to it later is in the filter too.
 */
export function taskStatusFilterFrom(
  pickedIds: readonly string[] | undefined,
  statuses: readonly TaskStatusRow[],
): Pick<TaskListFilters, "statusIds" | "categories"> {
  const byId = new Map(statuses.map((status) => [status.id, status]));
  const picked = new Set(pickedIds?.map((id) => resolveTaskStatus(id, byId)?.id ?? id));
  const live = statuses.filter(isCanonicalTaskStatus);
  const categories = [...new Set(live.map(({ category }) => category))].filter((category) =>
    live.every((status) => status.category !== category || picked.has(status.id)),
  );
  for (const { id, category } of live) if (categories.includes(category)) picked.delete(id);
  return {
    statusIds: picked.size > 0 ? [...picked] : undefined,
    categories: categories.length > 0 ? categories : undefined,
  };
}
