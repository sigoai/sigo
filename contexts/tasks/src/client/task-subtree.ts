import type { TaskRow } from "../contract.ts";

/** Returns the root and its live descendants as seen in the local replica. */
export function taskDeletionRows(rows: Iterable<TaskRow>, root: TaskRow): TaskRow[] {
  const children = new Map<string, TaskRow[]>();
  for (const task of rows) {
    if (task.deletedAt !== null || task.parentTaskId === null) continue;
    const siblings = children.get(task.parentTaskId);
    if (siblings) siblings.push(task);
    else children.set(task.parentTaskId, [task]);
  }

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
