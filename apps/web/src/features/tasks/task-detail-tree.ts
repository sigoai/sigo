import type { TaskRow } from "@sigo/tasks/contract";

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
