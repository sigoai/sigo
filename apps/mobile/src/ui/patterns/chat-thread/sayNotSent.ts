import type { ChatTerminal } from "@sigo/conversations/client";
import { Alert } from "react-native";

/** Says that a message did not go in when nobody looks at its chat, where the message field says it. */
export function sayNotSent(
  chat: Pick<ChatTerminal, "shown">,
  agentName: string,
  reason: string,
): void {
  if (chat.shown) return;
  Alert.alert(
    `${agentName} did not get your message`,
    `${reason} Your words are still in the message field.`.trim(),
  );
}
