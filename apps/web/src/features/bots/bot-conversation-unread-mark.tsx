import { StatusDot } from "../../ui/index.ts";

/**
 * The dot of Done for a conversation of a Bot that was answered and not opened since (design
 * decision 0238): at the end of its row in the list, and at the word `Conversations` in the title
 * row. Everywhere else unread is a weight, never a dot; `sigo/no-unread-dot` lets only this file
 * draw this one.
 */
export function BotConversationUnreadMark({ unread }: { readonly unread: boolean }) {
  return unread && <StatusDot status="done" className="h-3.5 w-2" />;
}
