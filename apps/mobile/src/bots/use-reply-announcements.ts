import { botReplyText } from "@sigo/bots/contract";
import { useEffect } from "react";
import { AccessibilityInfo } from "react-native";

import type { BotConversationActions } from "./use-bot-conversation.ts";

/** A screen reader hears each reply of a conversation once it is whole, while that conversation is on screen. */
export function useReplyAnnouncements(
  active: boolean,
  { store }: BotConversationActions["liveConversation"],
  /** None is the Main conversation. */
  conversationId?: string,
): void {
  useEffect(() => {
    if (!active) return;
    return store.subscribe((next, previous) => {
      const id = conversationId ?? next.live.bot?.ownerConversationId;
      const reply = id === undefined ? undefined : next.completedReplies[id];
      if (!reply || reply.id === previous.completedReplies[reply.conversationId]?.id) return;
      const text = botReplyText(reply.parts);
      if (text) AccessibilityInfo.announceForAccessibility(text);
    });
  }, [active, store, conversationId]);
}
