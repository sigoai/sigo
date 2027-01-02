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
  readonly currentAccountId: string | null;
  readonly roster: TaskActivityRoster;
}): TaskReviewStep | null {
  if (decision?.kind === "accepted")
    return isUnsent || wasAcceptedHere ? { kind: "accepted", isUnsent } : null;
  if (isClosed) return null;
  if (decision) return task.work ? null : { kind: "asked", isUnsent };
  const reviewer = assigneeAccountId(task.assignee);
  if (reviewer === null) return { kind: "unassigned" };
  if (reviewer === currentAccountId) return { kind: "decide" };
  return { kind: "teammate", name: roster.get(reviewer) ?? "its Assignee" };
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
