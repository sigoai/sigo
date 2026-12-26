import type { DeliveryEvidence } from "./delivery-evidence.ts";
import type { LentWork } from "./lending.ts";

/** Limits of `sigo-tasks`, which refuses longer text with `invalid_request`. */
export const MAX_LOCAL_TASK_TITLE_CHARS = 200;
export const MAX_LOCAL_TASK_DESCRIPTION_CHARS = 20_000;

/** How a Local Task reads to its owner. The Runtime derives it from the work on the Task. */
export type LocalTaskState = "needs_you" | "working" | "nobody_working" | "done" | "canceled";

/** `queued` waits for a place on the computer, `waiting_for_limit` for the agent's own limit. */
export type TaskAttemptState =
  | "queued"
  | "running"
  | "waiting_for_limit"
  | "delivered"
  | "gave_up"
  | "lost"
  | "canceled";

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
  /** Set when the state is `waiting_for_limit`. */
  readonly limitResetsAt?: number;
}

export interface TaskDeliveryRevision {
  /** Shown as r1, r2 and so on. */
  readonly number: number;
  readonly attemptId: string;
  readonly review: DeliveryReviewState;
  /** What the agent said it did. Untrusted text from an agent. */
  readonly summary: string;
}

/** Where an answer is typed: `screen` only in the terminal, because Sigo cannot read it in full. */
export type AgentRequestKind = "question" | "permission" | "list" | "screen";

export type AgentRequestState =
  | "with_bot"
  | "waits_for_owner"
  | "sending"
  | "answered"
  | "corrected";

export interface AgentRequestQuestion {
  readonly text: string;
  /** Several options can be chosen together. */
  readonly several: boolean;
  readonly options: readonly { readonly label: string; readonly description: string }[];
  readonly ownWords: boolean;
}

/** What an agent asked while it worked for a Bot. All text in it is untrusted. */
export interface AgentRequest {
  readonly id: string;
  readonly attemptId: string;
  readonly kind: AgentRequestKind;
  readonly state: AgentRequestState;
  readonly about: string;
  /** What runs after a yes, word for word. */
  readonly command: string;
  readonly files: readonly {
    readonly path: string;
    readonly added: number;
    readonly removed: number;
    readonly lines: readonly string[];
  }[];
  readonly questions: readonly AgentRequestQuestion[];
  /** The Guardrail that stopped it. */
  readonly guardrail?: string;
  /** Sigo knows an option that allows it this one time. */
  readonly canApprove: boolean;
  /** A Delegated answer. */
  readonly answeredByBot: boolean;
  readonly answer: string;
  readonly correction: string;
  /** The agent does not have the correction yet. */
  readonly correctionWaiting: boolean;
}

/** The answer to one question. `options` are places, counted from 0. */
export interface AgentRequestAnswer {
  readonly options: readonly number[];
  readonly text: string;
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
  /** What waits for an answer, and every answer of the Bot, oldest first. */
  readonly agentRequests: readonly AgentRequest[];
  /** The last loan of a terminal for this Task, also after it ended. */
  readonly lent?: LentWork;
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

/** One answer for every question of the request. */
export interface AnswerAgentRequestRequest extends CancelLocalTaskRequest {
  readonly requestId: string;
  readonly answers: readonly AgentRequestAnswer[];
}

/** Approves for this one time only, or refuses. */
export interface DecideAgentGuardrailRequest extends CancelLocalTaskRequest {
  readonly requestId: string;
  readonly approve: boolean;
}

/** Tells the agent what is wrong with an answer of the Bot. */
export interface CorrectAgentAnswerRequest extends CancelLocalTaskRequest {
  readonly requestId: string;
  readonly text: string;
}
