// `Seen` under the newest message of the owner (IOSBotChat `seen`, decision 0249).
import { botTurnConversation, type BotConversationStore } from "@sigo/bots/client";
import { useStore } from "@sigo/state/react";
import { Text } from "react-native";

/** From when the Bot begins with the message until its first word or step. A message that waits is not seen yet. */
export function BotSeen({
  conversation,
  turnId,
}: {
  readonly conversation: BotConversationStore;
  readonly turnId: string;
}) {
  const seen = useStore(conversation.store, ({ live }) => {
    const turn = botTurnConversation(live, turnId)?.activeTurn;
    return (
      turn?.turnId === turnId &&
      turn.parts.every((part) =>
        part.kind === "text"
          ? part.text === ""
          : part.kind === "status" && part.status !== "tool" && part.status !== "writing",
      )
    );
  });
  return (
    seen && (
      <Text
        testID="bot-message-seen"
        accessibilityLiveRegion="polite"
        className="mr-[4px] self-end text-label text-fg-muted"
      >
        Seen
      </Text>
    )
  );
}
