import type { TaskRow } from "../contract/tasks.ts";
import { resolveTaskStatus, type TaskStatusRow } from "./statuses.ts";

export interface SubTaskProgress {
  readonly completed: number;
  readonly started: number;
  readonly total: number;
  readonly counts: readonly { readonly status: TaskStatusRow; readonly count: number }[];
  readonly canceled: number;
}

/** Tasks with at least one direct sub-task that is not deleted, whatever its status. */
export function selectTaskIdsWithSubTasks(tasks: readonly TaskRow[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const { parentTaskId, deletedAt } of tasks) {
    if (parentTaskId !== null && deletedAt === null) ids.add(parentTaskId);
  }
  return ids;
}

/** Use the whole replica so filtering and folding never affect direct sub-task progress. */
export function selectSubTaskProgress(
  tasks: readonly TaskRow[],
  statuses: readonly TaskStatusRow[],
): ReadonlyMap<string, SubTaskProgress> {
  const statusesById = new Map(statuses.map((status) => [status.id, status]));
  const statusOrder = new Map(statuses.map((status, index) => [status.id, index]));
  const countsByParent = new Map<string, Map<string, number>>();
  for (const task of tasks) {
    if (task.parentTaskId === null || task.deletedAt !== null) continue;
    const counts = countsByParent.get(task.parentTaskId) ?? new Map<string, number>();
    const statusId = resolveTaskStatus(task.statusId, statusesById)?.id ?? task.statusId;
    counts.set(statusId, (counts.get(statusId) ?? 0) + 1);
    countsByParent.set(task.parentTaskId, counts);
  }

  const progress = new Map<string, SubTaskProgress>();
  for (const [parentId, statusCounts] of countsByParent) {
    let total = 0;
    let completed = 0;
    let started = 0;
    let canceled = 0;
    const counts = [];
    for (const [statusId, count] of statusCounts) {
      const status = statusesById.get(statusId);
      if (status?.category === "canceled") {
        canceled += count;
        continue;
      }
      total += count;
      if (!status) continue;
      if (status.category === "completed") completed += count;
      if (status.category === "started") started += count;
      counts.push({ status, count });
    }
    counts.sort(
      (a, b) => (statusOrder.get(a.status.id) ?? 0) - (statusOrder.get(b.status.id) ?? 0),
    );
    progress.set(parentId, { total, completed, started, counts, canceled });
  }
  return progress;
}
