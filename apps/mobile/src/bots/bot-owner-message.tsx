import { WAITS_FOR_ROOM_LINE, type BotConversationItem } from "@sigo/bots/contract";
import type { ReactNode } from "react";
import { Text, View } from "react-native";

import { useChatLook } from "../ui/patterns/chat-thread/useChatLook.ts";
import { BotAttachments, BotSkippedAttachments } from "./bot-attachments.tsx";

/** What the owner wrote, and the chat app if that is where: a message somebody else sent from it is noticed (0219). */
export function BotOwnerMessage({
  item: { seq, source, text, botId, conversationId, attachments, skippedAttachments },
  botName,
  withBot = true,
  sight,
}: {
  readonly item: Extract<BotConversationItem, { kind: "user_message" }>;
  readonly botName: string;
  /** The Bot has it. Otherwise its bubble is only an outline (decision 0272). */
  readonly withBot?: boolean;
  /** That the model cannot see its images, below everything else. */
  readonly sight?: ReactNode;
}) {
  const { reading } = useChatLook();
  const chatApp = source.kind === "chat_account" ? source.label : undefined;
  return (
    <View className="items-end gap-1.5">
      <BotAttachments
        attachments={attachments}
        botId={botId}
        conversationId={conversationId}
        side="end"
      />
      {text !== "" && (
        <View
          testID={`bot-msg-user-${seq}`}
          className={`max-w-[80%] rounded-[22px] px-[16px] py-[10px] ${withBot ? "bg-fill-primary" : "border border-line-control"}`}
        >
          <Text selectable className={`${withBot ? "text-fg-on-primary" : "text-fg"} ${reading}`}>
            {text}
          </Text>
        </View>
      )}
      {chatApp !== undefined && (
        <Text className="mx-4 max-w-[82%] text-label text-fg-muted">
          {`via \u2068${chatApp}\u2069`}
        </Text>
      )}
      <BotSkippedAttachments
        skipped={skippedAttachments}
        botName={botName}
        chatApp={chatApp}
        side="end"
      />
      {sight}
    </View>
  );
}

/** Under the newest message that does not fit. The card at the bottom has the ways on. */
export function WaitsForRoom() {
  return (
    <Text
      testID="bot-message-waits"
      accessibilityLiveRegion="polite"
      className="pl-[24px] pr-1 text-right text-body text-fg-muted"
    >
      {WAITS_FOR_ROOM_LINE}
    </Text>
  );
}
