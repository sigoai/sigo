import {
  assigneeAccountId,
  describeUnmetFindings,
  type TaskDeliveryRow,
  type TaskRow,
} from "@sigo/tasks/contract";

import type { TaskActivityRoster } from "./task-activity-people.tsx";

/** What the page asks of this person about the newest result (DeskTaskDetail board, `review*`). */
export type TaskReviewStep =
  | { readonly kind: "decide" }
  /** The Task above is reviewed in its place. `isMine` can still ask for changes here. */
  | { readonly kind: "above"; readonly above: TaskRow; readonly isMine: boolean }
  /** Someone else has the Task and decides. */
  | { readonly kind: "teammate"; readonly name: string }
  /** Nobody has the Task, so nobody is asked. */
  | { readonly kind: "unassigned" }
  /** Changes were asked for, and no agent has started on them. */
  | { readonly kind: "asked"; readonly isUnsent: boolean }
  /** Accepted on this device, and the Service does not know it yet. */
  | { readonly kind: "accepted_unsent" };

/** Null when nothing is left to do about it here. */
export function taskReviewStep({
  task,
  isClosed,
  delivery: { decision },
  isUnsent,
  reviewedWith,
  currentAccountId,
  roster,
}: {
  readonly task: Pick<TaskRow, "assignee" | "work">;
  readonly isClosed: boolean;
  readonly delivery: Pick<TaskDeliveryRow, "decision">;
  /** The decision waits here for a connection. */
  readonly isUnsent: boolean;
  /** The Task above that is reviewed in its place. */
  readonly reviewedWith: TaskRow | null;
  readonly currentAccountId: string | null;
  readonly roster: TaskActivityRoster;
}): TaskReviewStep | null {
  if (decision?.kind === "accepted") return isUnsent ? { kind: "accepted_unsent" } : null;
  if (isClosed) return null;
  if (decision) return task.work ? null : { kind: "asked", isUnsent };
  const reviewer = assigneeAccountId(task.assignee);
  if (reviewedWith)
    return { kind: "above", above: reviewedWith, isMine: reviewer === currentAccountId };
  if (reviewer === null) return { kind: "unassigned" };
  if (reviewer === currentAccountId) return { kind: "decide" };
  return { kind: "teammate", name: roster.get(reviewer) ?? "its Assignee" };
}

/** What `Accept` takes along below the Task, and which results there have something open. */
export function describeIncluded(included: readonly TaskRow[]): string {
  if (included.length === 0) return "";
  const count = included.length;
  // A row from before the Service counted them may have some, so it is named too.
  const open = included.filter(({ delivery }) => delivery?.unmet !== 0);
  const names = open.slice(0, 3).map(({ identifier, title }) => identifier ?? title);
  if (open.length > names.length) names.push(`${String(open.length - names.length)} more`);
  return [
    `Accept also settles ${count === 1 ? "1 sub-task" : `${String(count)} sub-tasks`}.`,
    open.length > 0 &&
      `Not everything is met and verified in ${new Intl.ListFormat("en").format(names)}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** What `Accept` does beyond what the result says is done. */
export function describeAccept(
  { findings }: Pick<TaskDeliveryRow, "findings">,
  work: TaskRow["work"],
  included: readonly TaskRow[],
): string {
  const unmet = describeUnmetFindings(findings);
  const count = findings.filter(({ finding }) => finding !== "met").length;
  return [
    unmet && `${unmet}. Accept includes ${count === 1 ? "it" : "them"}.`,
    describeIncluded(included),
    work && `${work.agentName} works on the Task again. Accept ends that work.`,
  ]
    .filter(Boolean)
    .join(" ");
}
