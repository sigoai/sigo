import { chatPrompt, promptIdentity } from "@sigo/conversations/headless";
import { EnvironmentRequestUnsent } from "@sigo/daemon-protocol";
import type {
  InboxPermissionPrompt,
  InboxRequest,
  QuickReplyKey,
  QuickReplySequenceKey,
  StaleRequest,
} from "@sigo/terminals/contract";

import type { previewInboxRequest, replyInboxRequest } from "../environment-api.ts";
import {
  EnvironmentError,
  isAccessDenied,
  type EnvironmentConnection,
} from "../environment/connection.ts";
import { AccessRefused } from "../environment/join.ts";
import { staleCopy } from "./quick-reply-view.ts";

/**
 * Outcome of an inline card reply: sent, stale (not sent), verification failed (not sent), access revoked (definitely not sent),
 * or unconfirmed (may have been delivered; do not resend). Verification failure, access revocation, and unconfirmed outcomes are distinct:
 * only the last requires the user to check the terminal for duplicates (SIGO-202 A4).
 */
export type CardReplyOutcome =
  | { kind: "sent" }
  | { kind: "stale"; stale: StaleRequest }
  | { kind: "failed" }
  | { kind: "forbidden" }
  | { kind: "refused" }
  | { kind: "unconfirmed" };

/** What an outcome that did not reach the terminal says, wherever the key was pressed. */
export function cardReplyProblem(outcome: Exclude<CardReplyOutcome, { kind: "sent" }>): string {
  switch (outcome.kind) {
    case "stale":
      return `${staleCopy(outcome.stale, null).title}. Reply was not sent.`;
    case "failed":
      return "Could not reach this computer. Nothing was sent.";
    case "forbidden":
      return "This device can view this terminal but not type into it.";
    case "refused":
      return "Not sent: access revoked. Return to Spaces and reopen this computer.";
    case "unconfirmed":
      return "Could not confirm delivery. Open the terminal to check before retrying.";
  }
}

/** The name of a question that the computer read from the terminal's screen. */
export function screenQuestion(permission: InboxPermissionPrompt | undefined): string | undefined {
  return permission && promptIdentity(chatPrompt(undefined, { title: "", permission }));
}

/** 403 `control_denied`: the device may view this terminal but not send input to it (definitely not sent). */
function isForbidden(error: unknown): boolean {
  return (
    error instanceof EnvironmentError && error.status === 403 && error.code === "control_denied"
  );
}

/** 401 / revocation means "definitely not sent": inform the user that access is revoked rather than warning about a possible duplicate. */
function isRefused(error: unknown): boolean {
  return error instanceof AccessRefused || isAccessDenied(error);
}

/**
 * Suppress banner actions while verification is in progress: the user may have already opened another terminal,
 * so a late verification result must not hijack navigation back (SIGO-202 A5).
 */
export function replyNoticeAction(
  verifying: boolean,
  action: { label: string; onPress: () => void },
): { label: string; onPress: () => void } | undefined {
  return verifying ? undefined : action;
}

/**
 * Verify and send a single key (decision 0036, pure flow): runs the same `inbox/preview` check as Quick reply and skips `inbox/reply` if the request is stale.
 * Failures during the send phase may have been delivered and report `unconfirmed` without auto-retrying; access denial is guaranteed unsent and reports `refused`.
 */
export async function sendCardReply({
  environment,
  request,
  key,
  question,
  signal,
  preview,
  send,
  canSend,
}: {
  environment: EnvironmentConnection;
  request: InboxRequest;
  /** One key, or several pressed in order (several questions answered together, decision 0141). */
  key: QuickReplyKey | readonly QuickReplySequenceKey[];
  /** Names the question that the card showed; undefined when its options are not known. */
  question?: string | undefined;
  signal: AbortSignal;
  preview: typeof previewInboxRequest;
  send: typeof replyInboxRequest;
  canSend?: (() => boolean) | undefined;
}): Promise<CardReplyOutcome> {
  if (canSend?.() === false) return { kind: "failed" };
  let checked: Awaited<ReturnType<typeof previewInboxRequest>>;
  try {
    checked = await preview(environment, request, signal);
  } catch (error) {
    // Verification did not complete, so nothing was sent; distinguish expiration/revocation from network failures.
    return isRefused(error) ? { kind: "refused" } : { kind: "failed" };
  }
  if (signal.aborted || canSend?.() === false) return { kind: "failed" };
  if (checked.status !== "current") return { kind: "stale", stale: checked };
  try {
    const input =
      typeof key === "string"
        ? { kind: "key" as const, key }
        : { kind: "keys" as const, keys: [...key] };
    const result = await send(environment, request, input, signal, canSend, question);
    return result.status === "sent" ? { kind: "sent" } : { kind: "stale", stale: result };
  } catch (error) {
    if (error instanceof EnvironmentRequestUnsent) return { kind: "failed" };
    if (isForbidden(error)) return { kind: "forbidden" };
    // Access refusal guarantees nothing was sent; only timeouts/disconnects leave delivery unknown without auto-resending.
    return isRefused(error) ? { kind: "refused" } : { kind: "unconfirmed" };
  }
}
