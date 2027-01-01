import { compareTaskPositions } from "../contract/task-sort.ts";
import type { TaskRow } from "../contract/tasks.ts";
import { isStatusCategoryClosed, resolveTaskStatus, type TaskStatusRow } from "./statuses.ts";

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

  for (const siblings of children.values()) siblings.sort(compareTaskPositions);
  return children;
}

function liveSubtree(
  children: ReadonlyMap<string, readonly TaskRow[]>,
  roots: readonly TaskRow[],
): TaskRow[] {
  const subtree: TaskRow[] = [];
  const seen = new Set<string>();
  const pending = [...roots];
  for (const task of pending) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    subtree.push(task);
    for (const child of children.get(task.id) ?? []) pending.push(child);
  }
  return subtree;
}

/** Returns the selected Tasks and their live descendants as seen in the local replica. */
export function selectTaskSubtree(rows: Iterable<TaskRow>, ...roots: TaskRow[]): TaskRow[] {
  return liveSubtree(indexLiveTaskChildren(rows), roots);
}

export function selectTaskDisposition(
  children: ReadonlyMap<string, readonly TaskRow[]>,
  parent: TaskRow,
  statuses: readonly TaskStatusRow[],
): { readonly openDescendants: readonly TaskRow[]; readonly canAccept: boolean } {
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const parentCategory = resolveTaskStatus(parent.statusId, statusById)?.category;
  const openDescendants: TaskRow[] = [];
  let completedCount = 0;
  for (const descendant of liveSubtree(children, [parent]).slice(1)) {
    const category = resolveTaskStatus(descendant.statusId, statusById)?.category;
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

/** Hidden closed rows are transparent to disclosure so their open descendants stay reachable. */
export function selectVisibleSubTasks(
  parentId: string,
  children: ReadonlyMap<string, readonly TaskRow[]>,
  expanded: ReadonlySet<string>,
  statuses: readonly TaskStatusRow[],
  hideCompleted: boolean,
): {
  readonly rows: readonly { readonly row: TaskRow; readonly depth: number }[];
  readonly hidden: number;
} {
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const rows: { row: TaskRow; depth: number }[] = [];
  const pending: { row: TaskRow; depth: number }[] = [];
  const visited = new Set([parentId]);
  let hidden = 0;

  function pushChildren(id: string, depth: number) {
    const siblings = children.get(id) ?? [];
    for (const row of siblings.toReversed()) pending.push({ row, depth });
  }

  pushChildren(parentId, 0);
  while (pending.length > 0) {
    const next = pending.pop();
    if (!next || visited.has(next.row.id)) continue;
    const { row, depth } = next;
    visited.add(row.id);
    const status = resolveTaskStatus(row.statusId, statusById);
    if (hideCompleted && status && isStatusCategoryClosed(status.category)) {
      hidden += 1;
      pushChildren(row.id, depth);
    } else {
      rows.push(next);
      if (expanded.has(row.id)) pushChildren(row.id, depth + 1);
    }
  }
  return { rows, hidden };
}
