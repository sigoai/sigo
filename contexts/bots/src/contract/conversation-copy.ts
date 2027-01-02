// What a client says about the conversations of a Bot (design decision 0238). The Web and the phone say the same.

/** The longest name of a conversation that the computer keeps. */
export const BOT_CONVERSATION_NAME_LENGTH = 200;

/** Above the field of an archived conversation. */
export const ARCHIVED_CONVERSATION_LINE = "Archived. Your next message brings it back.";

/** Why Main stands where an address or a page named another conversation. */
export const GONE_CONVERSATION_NOTICE =
  "The conversation in this link no longer exists. This is the Main conversation.";

/** When what was not sent to a deleted conversation is in the field of Main again. */
export const UNSENT_WORDS_BACK_NOTICE =
  "The conversation was deleted before your message reached it. Your words are in the field below.";

/** When the message that a link names is not in its conversation. */
export const GONE_MESSAGE_NOTICE = "The message in this link no longer exists.";

/** When the Task that a link names is not there. */
export const GONE_TASK_NOTICE = "The Task in this link no longer exists.";

/** Under the row of Main, while there is no other conversation. */
export function oneConversationLine(botName: string): string {
  return `A new conversation keeps a subject apart. ${botName} still knows its rules and what it remembers.`;
}

/** The page of a conversation that nothing was sent in yet. */
export function newConversationCopy(botName: string): {
  readonly title: string;
  readonly text: string;
} {
  return {
    title: "What is this one about?",
    text: `${botName} keeps it apart from your other conversations. It still knows its rules and what it remembers.`,
  };
}

/** The question before a conversation is deleted: what is lost, what stays, and what stops. */
export function deleteConversationCopy(
  name: string,
  botName: string,
  answering: boolean,
): { readonly title: string; readonly text: string } {
  const stops = answering ? ` ${botName} is answering in it now, and that stops.` : "";
  return {
    title: `Delete \u201c${name}\u201d?`,
    text: `Its messages and the cards in it that you have not answered are deleted for good, but its Tasks stay.${stops}`,
  };
}

/** The new name of a conversation. None when the owner wrote nothing, or the name that it has. */
export function changedConversationName(
  typed: string | undefined,
  name: string,
): string | undefined {
  const title = typed?.trim();
  return title && title !== name ? title : undefined;
}

/** Under the last message when the older ones could not be summed up, as long as everything still fits (0272). */
export function summaryFailedLine(botName: string): string {
  return `${botName} could not sum up the older messages. Nothing is lost, but its answers are slower until it can.`;
}

/** Under a message that does not fit. What can be done about it stands in the card at the bottom. */
export const WAITS_FOR_ROOM_LINE = "Waits until there is room";
