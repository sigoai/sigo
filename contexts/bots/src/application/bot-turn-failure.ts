import type {
  BotConversationItem,
  BotTurnFailureCode,
  BotTurnTerminalStatus,
  ErrorDecisionPayload,
} from "../contract.ts";

/**
 * Why a Bot turn failed: the engine settled it unanswered with an error (`model_error`), it was
 * cut off (`interrupted`), or an engine call threw (`exception`).
 */
export type BotTurnFailureReason = "model_error" | "interrupted" | "exception";

/** Engine settlements that end a turn without an answer and are not failures. */
export type BotTurnBenignReason = "aborted" | "superseded" | "nothing_to_answer";

/** What went wrong in one Bot turn, as reported to `describeTurnFailure`. */
export interface BotTurnFailureInput {
  readonly botId: string;
  readonly turnId: string;
  readonly reason: BotTurnFailureReason;
  readonly detail?: string | undefined;
  /** The thrown value when the engine call threw (for example a typed `ModelAccessError`). */
  readonly error?: unknown;
}

/**
 * Plain-words description of a failed Bot turn. Host daemon fills it from the coding plan
 * subprocess report (exit code, stderr tail, deadline) so the `Error` card states the cause.
 */
export interface BotTurnFailureDescription {
  readonly failureCode: BotTurnFailureCode;
  readonly summary: string;
  /** Agent or provider name used in the card title (for example `Codex`). */
  readonly agentName?: string | undefined;
  /** Executable name shown above the last output (for example `codex`). */
  readonly agentLabel?: string | undefined;
  readonly outputTail?: readonly string[] | undefined;
}

/** A Bot turn the service just started, before the engine resolves its model (turn log). */
export interface BotTurnStartedRecord {
  readonly botId: string;
  readonly turnId: string;
  readonly kind: "user" | "system";
  /** Model slot the turn runs on: `brain` for messages, the Routine's slot for Routine turns. */
  readonly modelSlot: "brain" | "routineCheap";
}

/** One structured record per settled Bot turn (ADR-0057 observability). */
export interface BotTurnSettledRecord {
  readonly botId: string;
  readonly turnId: string;
  readonly kind: "user" | "system";
  readonly modelSlot: "brain" | "routineCheap";
  readonly status: BotTurnTerminalStatus;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly failure?: BotTurnFailureDescription | undefined;
}

const MAX_SUMMARY = 2000;
const MAX_QUOTE = 4000;
const MAX_TAIL_LINES = 20;
const MAX_TAIL_LINE = 400;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Engine settlements that end a turn without an answer but are not failures. */
export function isBenignUnansweredReason(reason: string): reason is BotTurnBenignReason {
  return reason === "aborted" || reason === "superseded" || reason === "nothing_to_answer";
}

/** Failure fields for an engine call that threw (for example a typed `ModelAccessError`). */
export function thrownFailure(error: unknown): {
  readonly reason: "exception";
  readonly detail: string;
  readonly error: unknown;
} {
  return {
    reason: "exception",
    detail: error instanceof Error ? error.message : String(error),
    error,
  };
}

/** Map an engine's open-ended unanswered reason to the failure reasons a turn card knows. */
export function engineFailureReason(reason: string): BotTurnFailureReason {
  return reason === "interrupted" ? "interrupted" : "model_error";
}

/** Fallback description when Host daemon supplied none (for example a provider error text). */
export function defaultTurnFailureDescription(
  input: BotTurnFailureInput,
): BotTurnFailureDescription {
  const detail = input.detail?.trim();
  return {
    failureCode: input.reason === "interrupted" ? "interrupted" : "model_error",
    summary: detail && detail.length > 0 ? detail : "The Bot model returned no answer.",
  };
}

/** `Error` card payload for a Bot turn whose model stopped before answering (decision 0122). */
export function modelFailureCardPayload(input: {
  readonly turnId: string;
  readonly description: BotTurnFailureDescription;
  readonly userItem?: BotConversationItem | undefined;
}): ErrorDecisionPayload {
  const { description } = input;
  const tail = (description.outputTail ?? [])
    .slice(-MAX_TAIL_LINES)
    .map((line) => clip(line, MAX_TAIL_LINE));
  return {
    title: `${description.agentName ?? "The Bot model"} stopped before answering`,
    summary: clip(description.summary, MAX_SUMMARY),
    meta: "Turn ended",
    tried: [],
    cause: "model",
    turnId: input.turnId,
    failureCode: description.failureCode,
    ...(input.userItem !== undefined && { retryItemId: input.userItem.id }),
    ...(description.agentLabel !== undefined && { agentLabel: description.agentLabel }),
    ...(tail.length > 0 && { outputTail: tail }),
  };
}

function formatUncertainActionsNotice(uncertainActions: readonly string[] | undefined): string {
  if (!uncertainActions || uncertainActions.length === 0) return "";
  const unique = [...new Set(uncertainActions)];
  return ` An external action (${unique.join(", ")}) was interrupted before its result was confirmed and was not retried automatically; check whether it completed before retrying.`;
}

/**
 * `Error` card payload for a Routine turn cut off by a Host daemon or computer restart. There is no
 * Retry: a Routine prompt is not stored, so the Routine runs again on its next trigger.
 */
export function interruptedRoutineTurnCardPayload(input: {
  readonly turnId: string;
  readonly botName: string;
  readonly computerName: string;
  readonly uncertainActions?: readonly string[] | undefined;
}): ErrorDecisionPayload {
  return {
    title: "A Routine was interrupted",
    summary: `Sigo restarted on ${input.computerName} while ${input.botName} was working on a Routine, so it did not finish.${formatUncertainActionsNotice(input.uncertainActions)}`,
    meta: "Not finished",
    tried: [],
    cause: "interrupted",
    turnId: input.turnId,
    failureCode: "interrupted",
  };
}

/** `Error` card payload for a turn cut off by a Host daemon or computer restart (decision 0122). */
export function interruptedTurnCardPayload(input: {
  readonly turnId: string;
  readonly botName: string;
  readonly computerName: string;
  readonly userItem?: (BotConversationItem & { readonly kind: "user_message" }) | undefined;
  readonly uncertainActions?: readonly string[] | undefined;
}): ErrorDecisionPayload {
  return {
    title: "Your message was interrupted",
    summary: `Sigo restarted on ${input.computerName} while ${input.botName} was answering, so this message was not finished.${formatUncertainActionsNotice(input.uncertainActions)}`,
    meta: "Not answered",
    tried: [],
    cause: "interrupted",
    turnId: input.turnId,
    failureCode: "interrupted",
    ...(input.userItem !== undefined && {
      retryItemId: input.userItem.id,
      quote: clip(input.userItem.text, MAX_QUOTE),
    }),
  };
}
