import { DOMAIN_CODES, isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { ZodError } from "zod";

import { ATTACHMENT_OVER_SIZE, outOfSpace, type NotSentReason } from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import type { UploadProblem } from "./upload-tray.ts";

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

/** What stands beside an image or a file whose upload did not end with an Attachment (decision 0237). */
export function attachmentTrouble(error: unknown, computerName: string): UploadProblem {
  switch (isDaemonRpcError(error) ? error.domainCode : undefined) {
    case DOMAIN_CODES.ATTACHMENT_TOO_LARGE:
      return { problem: ATTACHMENT_OVER_SIZE, again: false };
    case DOMAIN_CODES.ATTACHMENT_NO_ROOM:
      return { problem: outOfSpace(computerName), again: true };
    default:
      return { problem: "Not added.", again: true };
  }
}

/** Why a change of the memory was not taken back. */
export function memoryUndoProblem(error: unknown): string {
  return isDaemonRpcError(error) && error.domainCode === DOMAIN_CODES.MEMORY_CHANGED_AGAIN
    ? "This note was changed since. Nothing was undone."
    : "Could not undo it. Memory is as it was. Try again.";
}

/** A message named an Attachment that waited for longer than a day, so it has to be uploaded again. */
export function isAttachmentGone(error: unknown): boolean {
  return isDaemonRpcError(error) && error.domainCode === DOMAIN_CODES.ATTACHMENT_NOT_FOUND;
}

/** Why the computer refused a message. Undefined without its answer: then nobody knows yet whether it arrived. */
export function notSentReason(error: unknown): NotSentReason | undefined {
  if (!isDaemonRpcError(error)) return undefined;
  switch (error.domainCode) {
    case DOMAIN_CODES.BOT_PAUSED:
      return "bot_paused";
    case DOMAIN_CODES.MODEL_NOT_READY:
      return "no_model";
    case DOMAIN_CODES.ATTACHMENT_NOT_FOUND:
      return "files_gone";
    case DOMAIN_CODES.BOT_NOT_FOUND:
      return "bot_gone";
    case DOMAIN_CODES.BOT_CONVERSATION_NOT_FOUND:
      return "conversation_gone";
  }
  switch (error.status) {
    case StatusCode.UNAVAILABLE:
    case StatusCode.DEADLINE_EXCEEDED:
    case StatusCode.CANCELLED:
    case StatusCode.UNSPECIFIED:
      return undefined;
    default:
      return "refused";
  }
}
