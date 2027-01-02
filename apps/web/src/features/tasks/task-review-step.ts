import {
  assigneeAccountId,
  describeDeliveryRisk,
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
  /** Accepted a moment ago, or the Service does not know it yet. */
  | { readonly kind: "accepted"; readonly isUnsent: boolean };

/** Null when nothing is left to do about it here. */
export function taskReviewStep({
  task,
  isClosed,
  delivery: { decision },
  isUnsent,
  wasAcceptedHere,
  reviewedWith,
  currentAccountId,
  roster,
}: {
  readonly task: Pick<TaskRow, "assignee" | "work">;
  readonly isClosed: boolean;
  readonly delivery: Pick<TaskDeliveryRow, "decision">;
  /** The decision waits here for a connection. */
  readonly isUnsent: boolean;
  /** On this page, by the person who has it open. */
  readonly wasAcceptedHere: boolean;
  /** The Task above that is reviewed in its place. */
  readonly reviewedWith: TaskRow | null;
  readonly currentAccountId: string | null;
  readonly roster: TaskActivityRoster;
}): TaskReviewStep | null {
  if (decision?.kind === "accepted")
    return isUnsent || wasAcceptedHere ? { kind: "accepted", isUnsent } : null;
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
export function describeIncluded(included: readonly TaskRow[]): string | undefined {
  const count = included.length;
  if (count === 0) return undefined;
  const settles = `Accept also settles ${count === 1 ? "1 sub-task" : `${String(count)} sub-tasks`}`;
  // A row from before the Service counted them may have some, so it is named too.
  const open = included.filter(({ delivery }) => delivery?.unmet !== 0);
  if (open.length === 0) return `${settles}.`;
  const names = open.slice(0, 3).map(({ identifier, title }) => identifier ?? title);
  if (open.length > names.length) names.push(`${String(open.length - names.length)} more`);
  return `${settles}. Not everything is met and verified in ${new Intl.ListFormat("en").format(names)}.`;
}

/** What is risky about it, in words, and what `Accept` ends. */
export function describeAccept(
  delivery: Pick<TaskDeliveryRow, "findings" | "checks">,
  work: TaskRow["work"],
): string {
  return [
    describeDeliveryRisk(delivery),
    work && `${work.agentName} works on the Task again, and Accept ends that`,
  ]
    .filter(Boolean)
    .join(". ");
}
