import { botReplyText } from "@sigo/bots/contract";
import { useEffect } from "react";
import { AccessibilityInfo } from "react-native";

import type { BotConversationActions } from "./use-bot-conversation.ts";

/** A screen reader hears each reply of the Main conversation once it is whole, while that conversation is on screen. */
export function useReplyAnnouncements(
  active: boolean,
  { store }: BotConversationActions["liveConversation"],
): void {
  useEffect(() => {
    if (!active) return;
    return store.subscribe((next, previous) => {
      const mainId = next.live.bot?.ownerConversationId;
      const reply = mainId === undefined ? undefined : next.completedReplies[mainId];
      if (!reply || reply.id === previous.completedReplies[reply.conversationId]?.id) return;
      const text = botReplyText(reply.parts);
      if (text) AccessibilityInfo.announceForAccessibility(text);
    });
  }, [active, store]);
}
