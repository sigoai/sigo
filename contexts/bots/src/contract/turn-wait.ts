import type { BotTurnWait } from "./conversation-list-schemas.ts";

const COUNTS = ["one", "two", "three"];

/** What holds the slots that a message waits for, by whose conversations those are. */
export type BusyConversations = Omit<BotTurnWait, "turnId">;

function counted(count: number, what: string): string {
  return `${COUNTS[count - 1] ?? count} ${what}${count === 1 ? "" : "s"}`;
}

/**
 * The line under a message of the owner that the Bot cannot answer yet, because it answers in as many conversations as
 * it can at once (design decision 0277). It counts what holds the slots, so that the number is true, and it names the
 * conversations of other people as Bot home does, because the owner does not find those in the list of conversations.
 */
export function turnWaitWords(
  { busyOwnerConversations, busyOutsideConversations }: BusyConversations,
  botName: string,
): string {
  const busy = [
    busyOwnerConversations > 0 && counted(busyOwnerConversations, "other conversation"),
    busyOutsideConversations > 0 && counted(busyOutsideConversations, "Outside conversation"),
  ].filter((part) => part !== false);
  return `Waits for its turn. ${botName} is busy in ${busy.join(" and ")}.`;
}
