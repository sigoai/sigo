import type { TaskRow } from "../contract/task-row.ts";
import { assigneeAccountId } from "./assignee.ts";
import { isStatusCategoryClosed, resolveTaskStatus, type TaskStatusRow } from "./statuses.ts";
import { selectTaskSubtree } from "./task-subtree.ts";

// One round of work is reviewed once (ADR-0132). Nothing here is stored: who is asked follows from the
// Tasks as they are, at the Service and on the page alike.

/** The part of a live Task that the rule reads. */
export type ReviewTask = Pick<
  TaskRow,
  "id" | "parentTaskId" | "statusId" | "assignee" | "work" | "delivery"
>;

function openTaskReader(statuses: readonly TaskStatusRow[]): (task: ReviewTask) => boolean {
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  return ({ statusId }) => {
    const category = resolveTaskStatus(statusId, statusById)?.category;
    return category === undefined || !isStatusCategoryClosed(category);
  };
}

const hasSamePerson = (one: ReviewTask, other: ReviewTask) => {
  const accountId = assigneeAccountId(one.assignee);
  return accountId !== null && accountId === assigneeAccountId(other.assignee);
};

/**
 * Reads which Task above a result is reviewed in its place: the topmost open one of the same person that
 * an agent works on, or that has a result which is not accepted. Null when the Task is asked about itself.
 * `findTask` returns live Tasks only.
 */
export function createReviewRule<T extends ReviewTask>(
  statuses: readonly TaskStatusRow[],
  findTask: (taskId: string) => T | undefined,
): (task: ReviewTask) => T | null {
  const isOpen = openTaskReader(statuses);
  return (task) => {
    const visited = new Set([task.id]);
    let reviewed: T | null = null;
    let id = task.parentTaskId;
    while (id !== null && !visited.has(id)) {
      visited.add(id);
      const above = findTask(id);
      if (!above) break;
      const isInRound =
        above.work !== undefined ||
        (above.delivery !== undefined && above.delivery.state !== "accepted");
      if (isInRound && isOpen(above) && hasSamePerson(task, above)) reviewed = above;
      id = above.parentTaskId;
    }
    return reviewed;
  };
}

/** Who is reviewed together with `task`, as its page needs it. */
export function selectTaskReview(
  task: TaskRow,
  rows: readonly TaskRow[],
  statuses: readonly TaskStatusRow[],
): { readonly reviewedWith: TaskRow | null; readonly included: readonly TaskRow[] } {
  const live = new Map(rows.flatMap((row) => (row.deletedAt === null ? [[row.id, row]] : [])));
  return {
    reviewedWith: createReviewRule(statuses, (id) => live.get(id))(task),
    included: selectIncludedResults(task, selectTaskSubtree(rows, task).slice(1), statuses),
  };
}

/** The Tasks below `root` whose results `Accept` on it includes: delivered, undecided and at rest. */
export function selectIncludedResults<T extends ReviewTask>(
  root: ReviewTask,
  below: readonly T[],
  statuses: readonly TaskStatusRow[],
): readonly T[] {
  const isOpen = openTaskReader(statuses);
  return below.filter(
    (task) =>
      task.delivery?.state === "open" &&
      task.work === undefined &&
      isOpen(task) &&
      hasSamePerson(root, task),
  );
}
