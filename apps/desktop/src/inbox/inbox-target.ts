import type { InboxTargetVm } from "sigo-native";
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
    kind: z.literal("botTask"),
    environmentId: z.string(),
    botId: z.string(),
    taskId: z.string(),
  }),
]);

/** Identity of an Inbox item across Computers, stable while its state changes. */
export function inboxTargetKey(target: InboxTargetVm): string {
  return target.kind === "terminal"
    ? `terminal:${target.environmentId}:${target.coreId}:${target.terminalId}`
    : `botTask:${target.environmentId}:${target.botId}:${target.taskId}`;
}

/** Whether two targets open the same place: the tasks of one Bot share its page. */
export function sameDestination(one: InboxTargetVm, other: InboxTargetVm): boolean {
  if (one.kind === "botTask" && other.kind === "botTask") {
    return one.environmentId === other.environmentId && one.botId === other.botId;
  }
  return inboxTargetKey(one) === inboxTargetKey(other);
}
