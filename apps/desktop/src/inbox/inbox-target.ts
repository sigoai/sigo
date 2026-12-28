import type { InboxTargetVm, OperationApprovalSliceVm } from "sigo-native";
import { z } from "zod";

/** Parses an Inbox target that crossed a text boundary: a palette row or a notification id. */
export const inboxTargetSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("terminal"),
    environmentId: z.string(),
    coreId: z.string(),
    terminalId: z.string(),
  }),
  z.object({
    kind: z.literal("botConversation"),
    environmentId: z.string(),
    botId: z.string(),
    taskId: z.string(),
  }),
  z.object({
    kind: z.literal("localTask"),
    environmentId: z.string(),
    botId: z.string(),
    taskId: z.string(),
  }),
]);

/** Identity of an Inbox item across Computers, stable while its state changes. */
export function inboxTargetKey(target: InboxTargetVm): string {
  return target.kind === "terminal"
    ? `terminal:${target.environmentId}:${target.coreId}:${target.terminalId}`
    : `${target.kind}:${target.environmentId}:${target.botId}:${target.taskId}`;
}

/** Identity of an operation that was asked for from outside a terminal. */
export function requestKey(environmentId: string, requestId: string): string {
  return `approval:${environmentId}:${requestId}`;
}

/** Who asks for approval: the agent of a terminal, or the request itself when it has no terminal. */
export function approvalKey(approval: OperationApprovalSliceVm): string {
  const { environmentId, coreId, terminalId, id } = approval;
  return terminalId === ""
    ? requestKey(environmentId, id)
    : inboxTargetKey({ kind: "terminal", environmentId, coreId, terminalId });
}
