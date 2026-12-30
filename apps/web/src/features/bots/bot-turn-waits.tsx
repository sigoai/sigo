import {
  botTurnWaitLine,
  type ActiveBotTurn,
  type BotConversationItem,
  type BotTurnWait,
} from "@sigo/bots/contract";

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

/**
 * One line under a message of the owner that the Bot cannot answer yet (design decision 0238, board `BotBlocks`
 * block `waitsTurn`). Nothing can be done about it and it ends by itself, so it is plain text with no button.
 */
export function BotTurnWaits({
  botName,
  wait,
}: {
  readonly botName: string;
  readonly wait: BotTurnWait;
}) {
  return (
    <p
      role="status"
      data-slot="bot-turn-waits"
      className="m-0 text-body-lg text-pretty text-fg-muted"
    >
      {botTurnWaitLine(botName, wait)}
    </p>
  );
}
