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

/** Who asks for approval: the agent of a terminal, or the request itself when it has no terminal. */
export function approvalKey(approval: OperationApprovalSliceVm): string {
  const { environmentId, coreId, terminalId, id } = approval;
  return terminalId === ""
    ? `approval:${environmentId}:${id}`
    : inboxTargetKey({ kind: "terminal", environmentId, coreId, terminalId });
}

/** Whether two targets open the same place: the tasks of one Bot share its page. */
export function sameDestination(one: InboxTargetVm, other: InboxTargetVm): boolean {
  if (one.kind === "botConversation" && other.kind === "botConversation") {
    return one.environmentId === other.environmentId && one.botId === other.botId;
  }
  return inboxTargetKey(one) === inboxTargetKey(other);
}
