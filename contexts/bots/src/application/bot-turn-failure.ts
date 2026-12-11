import type {
  BotConversationItem,
  BotTurnFailureCode,
  BotTurnTerminalStatus,
  ErrorDecisionPayload,
} from "../contract.ts";

/** What went wrong in one Bot turn, as reported to `describeTurnFailure`. */
export interface BotTurnFailureInput {
  readonly botId: string;
  readonly turnId: string;
  /** Engine settlement reason (for example `model_error`) or `exception` when a call threw. */
  readonly reason: string;
  readonly detail?: string | undefined;
  /** The thrown value when the engine call threw (for example a typed `ModelAccessError`). */
  readonly error?: unknown;
}

/**
 * Plain-words description of a failed Bot turn. Companion fills it from the coding plan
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

/** One structured record per settled Bot turn (ADR-0057 observability). */
export interface BotTurnSettledRecord {
  readonly botId: string;
  readonly turnId: string;
  readonly kind: "user" | "system";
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
export function isBenignUnansweredReason(reason: string): boolean {
  return reason === "superseded" || reason === "nothing_to_answer";
}

/** Fallback description when Companion supplied none (for example a provider error text). */
export function defaultTurnFailureDescription(
  input: BotTurnFailureInput,
): BotTurnFailureDescription {
  const detail = input.detail?.trim();
  return {
    failureCode: input.reason === "interrupted" ? "interrupted" : "model_error",
    summary: detail && detail.length > 0 ? detail : "The Bot model returned no answer.",
  };
}

/** `Error` card payload for a Bot turn whose model stopped before answering (decision 0119). */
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

/** `Error` card payload for a turn cut off by a Companion or computer restart (decision 0119). */
export function interruptedTurnCardPayload(input: {
  readonly turnId: string;
  readonly botName: string;
  readonly computerName: string;
  readonly userItem: BotConversationItem & { readonly kind: "user_message" };
}): ErrorDecisionPayload {
  return {
    title: "Your message was interrupted",
    summary: `Sigo restarted on ${input.computerName} while ${input.botName} was answering, so this message was not finished.`,
    meta: "Not answered",
    tried: [],
    cause: "interrupted",
    turnId: input.turnId,
    failureCode: "interrupted",
    retryItemId: input.userItem.id,
    quote: clip(input.userItem.text, MAX_QUOTE),
  };
}
