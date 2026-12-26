import type { DeliveryEvidence } from "./delivery-evidence.ts";

/** Limits of `sigo-tasks`, which refuses longer text with `invalid_request`. */
export const MAX_LOCAL_TASK_TITLE_CHARS = 200;
export const MAX_LOCAL_TASK_DESCRIPTION_CHARS = 20_000;

/** How a Local Task reads to its owner. The Runtime derives it from the work on the Task. */
export type LocalTaskState = "needs_you" | "working" | "nobody_working" | "done" | "canceled";

export type TaskAttemptState = "queued" | "running" | "delivered" | "gave_up" | "lost" | "canceled";

export type DeliveryReviewState =
  | "open"
  | "accepted"
  | "changes_requested"
  | "superseded"
  | "expired";

export interface TaskAttempt {
  readonly id: string;
  readonly state: TaskAttemptState;
  /** Why it gave up or could not start. Untrusted text from an agent or a tool. */
  readonly endingNote?: string;
  /** Set when the Attempt works in a terminal a person lent to the Bot. */
  readonly lentTerminal?: { readonly coreId: string; readonly terminalId: string };
  readonly requirementsVersion: number;
  /** Set when the agent delivered a result, also one that the Bot sent back. */
  readonly evidence?: DeliveryEvidence;
  readonly createdAt: number;
  readonly startedAt?: number;
  readonly endedAt?: number;
}

export interface TaskDeliveryRevision {
  /** Shown as r1, r2 and so on. */
  readonly number: number;
  readonly attemptId: string;
  readonly review: DeliveryReviewState;
  /** What the agent said it did. Untrusted text from an agent. */
  readonly summary: string;
}

/** Something only the owner can decide. */
export type OpenTaskDecision =
  | { readonly kind: "question"; readonly requestId: string }
  | { readonly kind: "failure"; readonly attemptId: string }
  | { readonly kind: "guardrail"; readonly requestId: string }
  | { readonly kind: "review"; readonly revision: number };

export interface LocalTask {
  readonly id: string;
  readonly botId: string;
  readonly title: string;
  readonly description: string;
  /** The `- [ ]` items of the description, for display. Edit the description to change them. */
  readonly checklist: readonly string[];
  readonly requirementsVersion: number;
  readonly state: LocalTaskState;
  /** Set when the state is `done`. */
  readonly acceptedRevision?: number;
  /** Oldest first. */
  readonly attempts: readonly TaskAttempt[];
  /** Oldest first. */
  readonly revisions: readonly TaskDeliveryRevision[];
  readonly openDecisions: readonly OpenTaskDecision[];
}

export interface EditLocalTaskRequest {
  readonly taskId: string;
  /** The version the person edited. */
  readonly requirementsVersion: number;
  readonly title: string;
  readonly description: string;
}

/** `operationId` is made up once per click, so sending a decision again changes nothing. */
export interface AcceptDeliveryRequest {
  readonly taskId: string;
  readonly revision: number;
  readonly operationId: string;
}

export interface RequestDeliveryChangesRequest extends AcceptDeliveryRequest {
  readonly feedback: string;
}

export interface CancelLocalTaskRequest {
  readonly taskId: string;
  readonly operationId: string;
}

/** Tells the Bot what to do about a failed Attempt. */
export interface AnswerTaskFailureRequest extends CancelLocalTaskRequest {
  readonly attemptId: string;
  readonly text: string;
}
