// Emoji reaction bar under a message: tapping adds or toggles the user's reaction; display-only when readOnly.
import { Pressable, Text, View } from "react-native";

import type { ChatReaction } from "./chatTypes.ts";

export function ReactionBar({
  reactions,
  readOnly,
  onReact,
}: {
  readonly reactions: readonly ChatReaction[];
  readonly readOnly: boolean;
  readonly onReact: (emoji: string) => void;
}) {
  if (reactions.length === 0) return null;
  return (
    <View className="flex-row flex-wrap gap-1.5">
      {reactions.map((reaction) => (
        <Pressable
          key={reaction.emoji}
          testID={`chat-reaction-${reaction.emoji}`}
          accessibilityRole="button"
          accessibilityLabel={`React with ${reaction.emoji}`}
          accessibilityState={{ selected: reaction.mine }}
          disabled={readOnly}
          onPress={() => onReact(reaction.emoji)}
          className={`rounded-full border px-2 py-0.5 ${
            reaction.mine ? "border-accent/40 bg-accent/10" : "border-line-hair bg-fill-regular"
          }`}
        >
          <Text className="text-caption text-fg">
            {reaction.emoji} {reaction.count}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
