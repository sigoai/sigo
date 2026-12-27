import { botReplyText } from "@sigo/bots/contract";
import { useEffect } from "react";
import { AccessibilityInfo } from "react-native";

import type { BotConversationActions } from "./use-bot-conversation.ts";

/** A screen reader hears each reply once it is whole, while its conversation is on screen. */
export function useReplyAnnouncements(
  active: boolean,
  { store }: BotConversationActions["liveConversation"],
): void {
  useEffect(() => {
    if (!active) return;
    return store.subscribe((next, previous) => {
      const reply = next.completedReply;
      if (!reply || reply.id === previous.completedReply?.id) return;
      const text = botReplyText(reply.parts);
      if (text) AccessibilityInfo.announceForAccessibility(text);
    });
  }, [active, store]);
}
