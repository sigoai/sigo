import {
  assigneeAccountId,
  createReviewRule,
  isStatusCategoryClosed,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";

/**
 * The next result that waits for this person, once the one of `taskId` is decided. The list that the Task was opened from
 * goes first, from this place on and then from its start, because the person goes through it. After that the longest wait.
 * A result that is reviewed with a Task above is not asked about by itself.
 */
export function nextReview({
  rows,
  statuses,
  taskId,
  accountId,
  listed = [],
  waitingSince,
}: {
  readonly rows: readonly TaskRow[];
  readonly statuses: readonly TaskStatusRow[];
  readonly taskId: string;
  readonly accountId: string | null;
  readonly listed?: readonly string[] | undefined;
  /** Since when a Task waits for this person, as far as it is known. */
  readonly waitingSince: (taskId: string) => number | undefined;
}): TaskRow | undefined {
  if (accountId === null) return undefined;
  const closed = new Set(
    statuses.filter(({ category }) => isStatusCategoryClosed(category)).map(({ id }) => id),
  );
  const live = new Map(rows.flatMap((row) => (row.deletedAt === null ? [[row.id, row]] : [])));
  const reviewedWith = createReviewRule(statuses, (id) => live.get(id));
  const waiting = rows.filter(
    (row) =>
      row.id !== taskId &&
      row.deletedAt === null &&
      row.delivery?.state === "open" &&
      !closed.has(row.statusId) &&
      assigneeAccountId(row.assignee) === accountId &&
      reviewedWith(row) === null,
  );
  const here = listed.indexOf(taskId);
  const order = [...listed.slice(here + 1), ...listed.slice(0, Math.max(here, 0))];
  const byId = new Map(waiting.map((row) => [row.id, row]));
  const inList = order.find((id) => byId.has(id));
  if (inList !== undefined) return byId.get(inList);
  const since = (row: TaskRow) => waitingSince(row.id) ?? row.updatedAt;
  return waiting.toSorted((a, b) => since(a) - since(b))[0];
}
