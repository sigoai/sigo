import type { BotModelReadiness } from "../contract/schemas.ts";

export type BotServiceErrorCode =
  | "bot_not_found"
  | "task_not_found"
  | "bot_paused"
  | "invalid_request"
  | "model_not_ready";

/** Typed domain error surfaced by `BotService` for stable HTTP error mapping. */
export class BotServiceError extends Error {
  readonly code: BotServiceErrorCode;

  constructor(code: BotServiceErrorCode, message: string) {
    super(message);
    this.name = "BotServiceError";
    this.code = code;
  }
}

/**
 * A send refused because the Bot model is not `Ready` (ADR-0057): no turn was created and nothing
 * was added to the conversation. Carries the readiness the client turns into a fix card.
 */
export class BotModelNotReadyError extends BotServiceError {
  readonly modelReadiness: BotModelReadiness;

  constructor(botName: string, modelReadiness: BotModelReadiness) {
    super("model_not_ready", `${botName} cannot answer until its Bot model is ready.`);
    this.name = "BotModelNotReadyError";
    this.modelReadiness = modelReadiness;
  }
}
