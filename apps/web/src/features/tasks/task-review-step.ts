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
  currentAccountId,
  roster,
}: {
  readonly task: Pick<TaskRow, "assignee" | "work">;
  readonly isClosed: boolean;
  readonly delivery: Pick<TaskDeliveryRow, "decision">;
  /** The decision waits here for a connection. */
  readonly isUnsent: boolean;
  readonly currentAccountId: string | null;
  readonly roster: TaskActivityRoster;
}): TaskReviewStep | null {
  if (decision?.kind === "accepted") return isUnsent ? { kind: "accepted_unsent" } : null;
  if (isClosed) return null;
  if (decision) return task.work ? null : { kind: "asked", isUnsent };
  const reviewer = assigneeAccountId(task.assignee);
  if (reviewer === null) return { kind: "unassigned" };
  if (reviewer === currentAccountId) return { kind: "decide" };
  return { kind: "teammate", name: roster.get(reviewer) ?? "its Assignee" };
}

/** What `Accept` does beyond what the result says is done. */
export function describeAccept(
  { findings }: Pick<TaskDeliveryRow, "findings">,
  work: TaskRow["work"],
): string {
  const unmet = describeUnmetFindings(findings);
  const count = findings.filter(({ finding }) => finding !== "met").length;
  return [
    unmet && `${unmet}. Accept includes ${count === 1 ? "it" : "them"}.`,
    work && `${work.agentName} works on the Task again. Accept ends that work.`,
  ]
    .filter(Boolean)
    .join(" ");
}
