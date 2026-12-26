import { DOMAIN_CODES, isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { ZodError } from "zod";

import { BotConversationError } from "./bot-conversation-protocol.ts";

/** Whether the Runtime refused a message because the Bot's model is not `Ready` (ADR-0057). */
export function isModelNotReady(error: unknown): boolean {
  return isDaemonRpcError(error) && error.domainCode === DOMAIN_CODES.MODEL_NOT_READY;
}

/**
 * Why the Bots of an online computer are unavailable, by who can end it: its owner on that computer
 * (`needsFix`: Migration drift), an update of that computer, or another try.
 */
export type BotsProblem = "needsFix" | "needsUpdate" | "failing";

/** Undefined when the computer did not answer: that is a state of the computer, not of its Bots. */
export function botsProblem(error: unknown): BotsProblem | undefined {
  if (error instanceof BotConversationError)
    return error.kind === "unsupported_version" ? "needsUpdate" : "failing";
  if (!isDaemonRpcError(error)) return undefined;
  if (error.domainCode === DOMAIN_CODES.STORE_MIGRATION_DRIFT) return "needsFix";
  return error.status === StatusCode.UNIMPLEMENTED ? "needsUpdate" : "failing";
}

/**
 * Classify a failed conversation read. Only these stable codes can establish that a Bot is missing
 * or that its conversation format is newer; other failures keep their own type.
 */
export function botConversationReadError(error: unknown): unknown {
  if (isDaemonRpcError(error)) {
    if (error.domainCode === DOMAIN_CODES.BOT_NOT_FOUND)
      return new BotConversationError("not_found", error);
    if (error.domainCode === DOMAIN_CODES.BOT_CONVERSATION_VERSION_MISMATCH)
      return new BotConversationError("unsupported_version", error);
  }
  if (error instanceof ZodError || error instanceof SyntaxError)
    return new BotConversationError("invalid_response", error);
  return error;
}
