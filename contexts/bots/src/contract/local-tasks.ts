import type { BotAttachment } from "./attachments.ts";
import type { CapturedChanges, DeliveryEvidence } from "./delivery-evidence.ts";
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

/** Why there is a new Attempt. The origins of the Attempts of a Task say what was tried. */
export type TaskAttemptOrigin =
  | "dispatched"
  | "lent"
  | "sent_back"
  | "changes_requested"
  | "restarted";

export type TaskAttemptFailure = "no_directory" | "not_started" | "gave_up" | "terminal_gone";

export interface CoreTerminalRef {
  readonly coreId: string;
  readonly terminalId: string;
}

/** A conversation an agent keeps under its own ID. */
export interface AgentConversationRef {
  /** The agent's app id, such as `claude-code`. */
  readonly agent: string;
  readonly id: string;
}

export interface TaskAttempt {
  readonly id: string;
  readonly state: TaskAttemptState;
  readonly origin: TaskAttemptOrigin;
  /** Set when it gave up or was lost. */
  readonly failure?: TaskAttemptFailure;
  /** Why it gave up or could not start. Untrusted text from an agent or a tool. */
  readonly endingNote?: string;
  /** Set when the Attempt works in a terminal a person lent to the Bot. */
  readonly lentTerminal?: CoreTerminalRef;
  /** The terminal the Bot started. `inUse` ends once Sigo stopped it or the Bot may not use it any more. */
  readonly botTerminal?: CoreTerminalRef & { readonly inUse: boolean };
  /** The agent's own conversation, which can be read on this computer once the terminal is gone. */
  readonly conversation?: AgentConversationRef;
  readonly requirementsVersion: number;
  /** Set when the agent delivered a result, also one that the Bot sent back. */
  readonly evidence?: DeliveryEvidence;
  readonly createdAt: number;
  readonly startedAt?: number;
  readonly endedAt?: number;
  /** Set when the state is `waiting_for_limit`. */
  readonly limitResetsAt?: number;
  /**
   * Set while words for the agent wait for its message field: the owner has unsent text there, or Sigo
   * cannot read it. It goes away by itself.
   */
  readonly messageWaits?: MessageWaitReason;
}

/** The message field holds a person's text, or Sigo cannot tell what it holds. */
export type MessageWaitReason = "unsent_text" | "field_not_readable";

export interface TaskDeliveryRevision {
  /** Shown as r1, r2 and so on. */
  readonly number: number;
  readonly attemptId: string;
  readonly review: DeliveryReviewState;
  /** What the agent said it did. Untrusted text from an agent. */
  readonly summary: string;
  /** What it says about what the owner asked, in the words of the Bot. Absent for an old one. */
  readonly conclusion?: string;
  readonly presentedAt: number;
  /** Set when a newer revision replaced it. */
  readonly supersededBy?: number;
  /** Set once a person accepted it or asked for changes. */
  readonly answeredAt?: number;
}

/** A Worktree that Sigo made and kept after Accept, because it holds more than the accepted revision. */
export interface KeptWorktree {
  readonly attemptId: string;
  readonly directory: string;
  /** Why it stays, as a sentence. */
  readonly reason: string;
  /** What differs from the accepted revision. Unset when that is not known. */
  readonly changes?: CapturedChanges;
  /** Names exactly this content. Without it only the owner can remove the Worktree. */
  readonly discardToken?: string;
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
  /** Why the Bot answered so, or passed it to its owner. */
  readonly reason?: string;
  readonly correction: string;
  /** The agent does not have the correction yet. */
  readonly correctionWaiting: boolean;
  readonly askedAt: number;
  readonly answeredAt?: number;
  /** Only the terminal shows all of it. */
  readonly cut: boolean;
  /** Its screen says only that nobody is signed in to the agent. */
  readonly agentNotSignedIn?: boolean;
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

/** An image or a file that every agent on a Task gets a copy of. It stays in the conversation it came with. */
export interface TaskAttachment {
  readonly conversationId: string;
  readonly attachment: BotAttachment;
}

export interface LocalTask {
  readonly outsideOrigin?: import("./decision-card-schemas.ts").DecisionOrigin;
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
  /** In the order its agents have them. Only the owner sees them. Absent without any. */
  readonly attachments?: readonly TaskAttachment[];
  /** Oldest first. */
  readonly attempts: readonly TaskAttempt[];
  /** Oldest first. */
  readonly revisions: readonly TaskDeliveryRevision[];
  readonly openDecisions: readonly OpenTaskDecision[];
  readonly keptWorktrees: readonly KeptWorktree[];
  /**
   * Where the accepted result is, when it is on no branch. Nothing is left to decide about it, and it is
   * absent once the folder is gone.
   */
  readonly resultDirectory?: string;
  /** The branch Sigo made for the accepted result. The owner may have renamed or deleted it since. */
  readonly resultBranch?: string;
  /** Why the accepted result could not be put on a branch, and where it is instead. */
  readonly resultBranchProblem?: string;
  /** The terminal of its agent cannot be reached now, so what the agent does is not known. */
  readonly coreUnreachable?: boolean;
  /** What waits for an answer, and every answer of the Bot, oldest first. */
  readonly agentRequests: readonly AgentRequest[];
  /** The last loan of a terminal for this Task, also after it ended. */
  readonly lent?: LentWork;
  /** What the owner and the Bot say about it, and what the Bot said when something happened to it. */
  readonly conversationId?: string;
  /** Where the owner asked for it. Absent when nobody asked in a conversation that is still there. */
  readonly askedIn?: string;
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

/** Starts the failed work again, or tells the Bot what to do about it. */
export type AnswerTaskFailureRequest = CancelLocalTaskRequest & {
  readonly attemptId: string;
} & ({ readonly restart: true } | { readonly text: string });

/** Goes on, as a new Task, with what an accepted one left in a Worktree. */
export interface OpenFollowUpTaskRequest extends CancelLocalTaskRequest {
  readonly attemptId: string;
  readonly title: string;
  readonly description: string;
}

export interface DiscardKeptWorktreeRequest {
  readonly taskId: string;
  readonly attemptId: string;
  readonly discardToken: string;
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
