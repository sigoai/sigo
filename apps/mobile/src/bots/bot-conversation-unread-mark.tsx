import { StatusDot } from "../ui/index.ts";

/**
 * The dot of Done for a conversation of a Bot that was answered and not opened since (design decision 0238), at the end
 * of its row in the list. Everywhere else unread is a weight, never a dot; `sigo/no-unread-dot` lets only this file and
 * its Web twin draw this one.
 */
export function BotConversationUnreadMark({ unread }: { readonly unread: boolean }) {
  return unread && <StatusDot status="done" size="lg" />;
}
