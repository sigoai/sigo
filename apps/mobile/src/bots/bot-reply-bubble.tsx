// What a Bot says, on a light ground beside the owner's black one (IOSBotChat board, decision 0249).
import { View } from "react-native";

import { ChatMarkdown } from "../ui/patterns/chat-thread/ChatMarkdown.tsx";

export function BotReplyBubble({
  text,
  streaming = false,
}: {
  readonly text: string;
  readonly streaming?: boolean;
}) {
  return (
    <View className="max-w-[88%] self-start rounded-[22px] bg-surface-card-plain px-[16px] py-[10px]">
      <ChatMarkdown text={text} streaming={streaming} bubble />
    </View>
  );
}
