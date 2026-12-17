import {
  BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE,
  BOT_NOT_FOUND_DOMAIN_CODE,
  isDaemonRpcError,
  MODEL_NOT_READY_DOMAIN_CODE,
} from "@sigo/daemon-protocol";
import { ZodError } from "zod";

import { BotConversationError } from "./bot-conversation-protocol.ts";

/** Whether the Runtime refused a message because the Bot's model is not `Ready` (ADR-0057). */
export function isModelNotReady(error: unknown): boolean {
  return isDaemonRpcError(error) && error.domainCode === MODEL_NOT_READY_DOMAIN_CODE;
}

/**
 * Classify a failed conversation read. Only these stable codes can establish that a Bot is missing
 * or that its conversation format is newer; other failures keep their own type.
 */
export function botConversationReadError(error: unknown): unknown {
  if (isDaemonRpcError(error)) {
    if (error.domainCode === BOT_NOT_FOUND_DOMAIN_CODE)
      return new BotConversationError("not_found", error);
    if (error.domainCode === BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE)
      return new BotConversationError("unsupported_version", error);
  }
  if (error instanceof ZodError || error instanceof SyntaxError)
    return new BotConversationError("invalid_response", error);
  return error;
}
