import {
  isStatusCategoryClosed,
  resolveTaskStatus,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { ProjectOutcome } from "@sigo/workspaces/contract";

export interface ProjectTask {
  task: TaskRow;
  status: TaskStatusRow | undefined;
  depth: number;
}

export interface OutcomeGroup {
  outcome: ProjectOutcome | null;
  open: ProjectTask[];
  finished: number;
  deliveries: TaskRow[];
}

export function projectGroups(
  outcomes: readonly ProjectOutcome[],
  tasks: readonly TaskRow[],
  statuses: readonly TaskStatusRow[],
) {
  const groups = new Map<string | null, OutcomeGroup>();
  for (const outcome of outcomes)
    groups.set(outcome.id, { outcome, open: [], finished: 0, deliveries: [] });
  const unsorted: OutcomeGroup = { outcome: null, open: [], finished: 0, deliveries: [] };
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const children = new Map<string, TaskRow[]>();
  const roots: TaskRow[] = [];
  for (const task of tasks) {
    if (task.parentTaskId === null) roots.push(task);
    else {
      const siblings = children.get(task.parentTaskId);
      if (siblings) siblings.push(task);
      else children.set(task.parentTaskId, [task]);
    }
  }
  // A descendant always follows its root, even when only the root has an outcome id.
  for (const root of roots) {
    const group = groups.get(root.outcomeId) ?? unsorted;
    const stack = [{ task: root, depth: 0 }];
    while (stack.length) {
      const { task, depth } = stack.pop()!;
      if (group.outcome && task.delivery?.state === "accepted") group.deliveries.push(task);
      const status = resolveTaskStatus(task.statusId, statusById);
      if (status && isStatusCategoryClosed(status.category)) group.finished++;
      else group.open.push({ task, status, depth });
      for (const child of children.get(task.id)?.toReversed() ?? []) {
        stack.push({ task: child, depth: depth + 1 });
      }
    }
  }
  if (unsorted.open.length || unsorted.finished) groups.set(null, unsorted);
  return [...groups.values()];
}
