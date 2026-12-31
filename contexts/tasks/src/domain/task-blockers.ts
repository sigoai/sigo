import { findTaskStatusByRole, resolveTaskStatus, type TaskStatusRow } from "./statuses.ts";
import type { TaskRelation } from "./task-relations.ts";

// When a blocker lets go (ADR-0132). `contexts/tasks/fixtures/open-blockers.json` holds the cases
// that this rule and its Rust counterpart both have to pass.

/** The part of a live Task that the rule reads. */
export interface BlockerTask {
  readonly id: string;
  readonly parentTaskId: string | null;
  readonly statusId: string;
}

type TaskDelivery = "open" | "delivered" | "closed";

/**
 * How far the result of a Task is. Delivery revisions are not on the Workspace yet, so the status
 * for review requests stands for a delivered one: this function is the only place that says so, and
 * the revision replaces it (ADR-0132, part 3).
 */
function taskDeliveryReader(
  statuses: readonly TaskStatusRow[],
): (statusId: string) => TaskDelivery {
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const review = findTaskStatusByRole(statuses, "review_requested")?.id;
  // A status that also means started work or requested changes does not say that anything is delivered.
  const ambiguous =
    review === findTaskStatusByRole(statuses, "work_started")?.id ||
    review === findTaskStatusByRole(statuses, "changes_requested")?.id;
  return (statusId) => {
    const status = resolveTaskStatus(statusId, statusById);
    if (status?.category === "completed" || status?.category === "canceled") return "closed";
    return status !== undefined && status.id === review && !ambiguous ? "delivered" : "open";
  };
}

/**
 * Reads which blockers still hold a Task: `openBlockers(taskId, blockerIds)` keeps their order.
 * `findTask` returns live Tasks only, because a deleted one holds nothing.
 */
export function createBlockerRule(
  statuses: readonly TaskStatusRow[],
  findTask: (taskId: string) => BlockerTask | undefined,
): (taskId: string, blockerIds: readonly string[]) => string[] {
  const deliveryOf = taskDeliveryReader(statuses);

  function topLevelId(taskId: string): string {
    const visited = new Set<string>();
    let id = taskId;
    while (!visited.has(id)) {
      visited.add(id);
      const parentTaskId = findTask(id)?.parentTaskId;
      if (!parentTaskId) break;
      id = parentTaskId;
    }
    return id;
  }

  return (taskId, blockerIds) =>
    blockerIds.filter((blockerId) => {
      const blocker = findTask(blockerId);
      if (!blocker) return false;
      const delivery = deliveryOf(blocker.statusId);
      if (delivery === "closed") return false;
      return delivery === "open" || topLevelId(taskId) !== topLevelId(blockerId);
    });
}

/** The Tasks that each open Task waits on now, by Task id. A Task that waits on nothing has no entry. */
export function selectOpenBlockers<T extends BlockerTask & { readonly deletedAt: number | null }>(
  tasks: Iterable<T>,
  statuses: readonly TaskStatusRow[],
  relations: Iterable<TaskRelation>,
): ReadonlyMap<string, readonly T[]> {
  const blockersByTask = new Map<string, string[]>();
  for (const { kind, taskId, relatedTaskId } of relations) {
    if (kind !== "blocked_by") continue;
    const blockers = blockersByTask.get(taskId);
    if (blockers) blockers.push(relatedTaskId);
    else blockersByTask.set(taskId, [relatedTaskId]);
  }
  const waiting = new Map<string, readonly T[]>();
  if (blockersByTask.size === 0) return waiting;

  const live = new Map<string, T>();
  for (const task of tasks) if (task.deletedAt === null) live.set(task.id, task);
  const deliveryOf = taskDeliveryReader(statuses);
  const openBlockers = createBlockerRule(statuses, (id) => live.get(id));
  for (const [taskId, blockerIds] of blockersByTask) {
    const task = live.get(taskId);
    if (!task || deliveryOf(task.statusId) === "closed") continue;
    const open = openBlockers(taskId, blockerIds).flatMap((id) => live.get(id) ?? []);
    if (open.length > 0) waiting.set(taskId, open);
  }
  return waiting;
}

/** "Waiting on PAY-39", "Waiting on PAY-39 and PAY-44", then "Waiting on 3 Tasks". */
export function formatWaitingOn(identifiers: readonly string[]): string {
  return identifiers.length > 2
    ? `Waiting on ${String(identifiers.length)} Tasks`
    : `Waiting on ${identifiers.join(" and ")}`;
}
