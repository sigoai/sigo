export type BotServiceErrorCode =
  | "bot_not_found"
  | "task_not_found"
  | "bot_paused"
  | "invalid_request";

/** Typed domain error surfaced by `BotService` for stable HTTP error mapping. */
export class BotServiceError extends Error {
  readonly code: BotServiceErrorCode;

  constructor(code: BotServiceErrorCode, message: string) {
    super(message);
    this.name = "BotServiceError";
    this.code = code;
  }
}
