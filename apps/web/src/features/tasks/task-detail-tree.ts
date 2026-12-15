import type { TaskRow } from "@sigo/tasks/contract";

export function indexTaskChildren(
  rows: readonly TaskRow[],
): ReadonlyMap<string, readonly TaskRow[]> {
  const childrenByParent = new Map<string, TaskRow[]>();
  for (const row of rows) {
    if (row.deletedAt !== null || row.parentTaskId === null) continue;
    const children = childrenByParent.get(row.parentTaskId);
    if (children) children.push(row);
    else childrenByParent.set(row.parentTaskId, [row]);
  }
  for (const children of childrenByParent.values()) {
    children.sort((a, b) => {
      if (a.sortKey === b.sortKey) return a.id < b.id ? -1 : Number(a.id !== b.id);
      if (a.sortKey === null) return 1;
      if (b.sortKey === null) return -1;
      return a.sortKey < b.sortKey ? -1 : 1;
    });
  }
  return childrenByParent;
}

export function taskAncestors(task: TaskRow, rows: readonly TaskRow[]): TaskRow[] {
  if (task.parentTaskId === null) return [];
  const activeById = new Map(
    rows.filter((row) => row.deletedAt === null).map((row) => [row.id, row]),
  );
  const ancestors: TaskRow[] = [];
  const visited = new Set([task.id]);
  let ancestor = activeById.get(task.parentTaskId);

  while (ancestor && !visited.has(ancestor.id)) {
    ancestors.push(ancestor);
    visited.add(ancestor.id);
    ancestor = ancestor.parentTaskId === null ? undefined : activeById.get(ancestor.parentTaskId);
  }
  return ancestors.toReversed();
}

export function taskSubtreeIds(
  rootId: string,
  childrenByParent: ReadonlyMap<string, readonly TaskRow[]>,
): ReadonlySet<string> {
  const ids = new Set<string>();
  const pending = [rootId];
  while (pending.length > 0) {
    const id = pending.pop();
    if (!id || ids.has(id)) continue;
    ids.add(id);
    for (const child of childrenByParent.get(id) ?? []) pending.push(child.id);
  }
  return ids;
}
