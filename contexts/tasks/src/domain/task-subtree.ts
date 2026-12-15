import type { TaskRow } from "../contract/tasks.ts";
import { isStatusCategoryClosed, type TaskStatusRow } from "./statuses.ts";

export function indexLiveTaskChildren(
  rows: Iterable<TaskRow>,
): ReadonlyMap<string, readonly TaskRow[]> {
  const children = new Map<string, TaskRow[]>();
  for (const task of rows) {
    if (task.deletedAt !== null || task.parentTaskId === null) continue;
    const siblings = children.get(task.parentTaskId);
    if (siblings) siblings.push(task);
    else children.set(task.parentTaskId, [task]);
  }

  return children;
}

function liveSubtree(children: ReadonlyMap<string, readonly TaskRow[]>, root: TaskRow): TaskRow[] {
  const subtree: TaskRow[] = [];
  const seen = new Set<string>();
  const pending = [root];
  for (const task of pending) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    subtree.push(task);
    for (const child of children.get(task.id) ?? []) pending.push(child);
  }
  return subtree;
}

/** Returns the root and its live descendants as seen in the local replica. */
export function taskDeletionRows(rows: Iterable<TaskRow>, root: TaskRow): TaskRow[] {
  return liveSubtree(indexLiveTaskChildren(rows), root);
}

export function selectTaskDisposition(
  children: ReadonlyMap<string, readonly TaskRow[]>,
  parent: TaskRow,
  statuses: readonly TaskStatusRow[],
): { readonly openDescendants: readonly TaskRow[]; readonly canAccept: boolean } {
  const categories = new Map(statuses.map(({ id, category }) => [id, category]));
  const parentCategory = categories.get(parent.statusId);
  const openDescendants: TaskRow[] = [];
  let completedCount = 0;
  for (const descendant of liveSubtree(children, parent).slice(1)) {
    const category = categories.get(descendant.statusId);
    if (category === "completed") completedCount += 1;
    else if (category !== "canceled") openDescendants.push(descendant);
  }
  return {
    openDescendants,
    canAccept:
      parent.deletedAt === null &&
      parentCategory !== undefined &&
      !isStatusCategoryClosed(parentCategory) &&
      completedCount > 0 &&
      openDescendants.length === 0,
  };
}
