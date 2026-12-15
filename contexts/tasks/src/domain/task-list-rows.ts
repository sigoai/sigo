import { compareTaskPositions } from "../contract/task-sort.ts";
import type { TaskRow } from "../contract/tasks.ts";

export type SubTaskDisplayMode = "nested" | "flat" | "hidden";

export interface TaskListPresentationOptions {
  readonly subTasks: SubTaskDisplayMode;
  readonly collapsedTaskIds?: ReadonlySet<string> | undefined;
}

export interface TaskListPresentationRow {
  readonly task: TaskRow;
  readonly depth: number;
  readonly expanded?: boolean | undefined;
}

export function buildTaskListRows(
  tasks: readonly TaskRow[],
  options: TaskListPresentationOptions,
): TaskListPresentationRow[] {
  if (options.subTasks !== "nested") return tasks.map((task) => ({ task, depth: 0 }));

  const matchingIds = new Set(tasks.map(({ id }) => id));
  const childrenById = new Map<string, TaskRow[]>();
  const roots: TaskRow[] = [];
  for (const task of tasks) {
    const parentId = task.parentTaskId;
    if (parentId === null || !matchingIds.has(parentId)) {
      roots.push(task);
      continue;
    }
    const siblings = childrenById.get(parentId);
    if (siblings) siblings.push(task);
    else childrenById.set(parentId, [task]);
  }
  for (const children of childrenById.values()) children.sort(compareTaskPositions);

  const rows: TaskListPresentationRow[] = [];
  const visited = new Set<string>();
  function append(root: TaskRow) {
    const stack = [{ task: root, depth: 0, visible: true }];
    for (let next = stack.pop(); next; next = stack.pop()) {
      const { task, depth, visible } = next;
      if (visited.has(task.id)) continue;
      visited.add(task.id);
      const children = childrenById.get(task.id);
      const expanded = children ? !options.collapsedTaskIds?.has(task.id) : undefined;
      if (visible) rows.push({ task, depth, expanded });
      if (!children) continue;
      for (let index = children.length - 1; index >= 0; index -= 1) {
        const child = children[index];
        if (child) stack.push({ task: child, depth: depth + 1, visible: visible && !!expanded });
      }
    }
  }

  for (const root of roots) append(root);
  // Keep matching Tasks reachable even if an optimistic replica temporarily contains a cycle.
  if (visited.size < tasks.length) {
    for (const task of tasks) if (!visited.has(task.id)) append(task);
  }
  return rows;
}
