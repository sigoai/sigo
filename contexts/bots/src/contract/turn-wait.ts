import type { BotTurnWait } from "./conversation-list-schemas.ts";
import type { ActiveBotTurn, BotConversationItem } from "./conversation-schemas.ts";

const COUNTS = ["one", "two", "three"];

function counted(count: number, what: string): string {
  return `${COUNTS[count - 1] ?? count} ${what}${count === 1 ? "" : "s"}`;
}

/**
 * The line under a message of the owner that the Bot cannot answer yet (design decision 0238). It
 * counts what holds the slots, so that the number is true, and it names the conversations of other
 * people as Bot home does, because the owner does not find those in the list of conversations.
 */
export function botTurnWaitLine(botName: string, wait: BotTurnWait): string {
  const busy = [
    wait.busyOwnerConversations > 0 && counted(wait.busyOwnerConversations, "other conversation"),
    wait.busyOutsideConversations > 0 &&
      counted(wait.busyOutsideConversations, "Outside conversation"),
  ].filter((part) => part !== false);
  return `${botName} is busy in ${busy.join(" and ")}. It answers here when one of them is done.`;
}

/**
 * The message that the line stands under: the newest one of the turn that waits. None once that turn
 * runs, which the stream can say before the list does.
 */
export function waitingMessageId(
  items: readonly BotConversationItem[],
  activeTurn: ActiveBotTurn | null,
  wait: BotTurnWait | undefined,
): string | undefined {
  if (!wait || activeTurn?.turnId === wait.turnId) return undefined;
  return items.findLast((item) => item.kind === "user_message" && item.turnId === wait.turnId)?.id;
}
