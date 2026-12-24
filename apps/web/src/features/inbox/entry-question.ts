import type { ConversationEntry } from "@sigo/conversations/contract";
import { chatPrompt, promptIdentity, type ChatPrompt } from "@sigo/conversations/headless";
import type { InboxEntry, QuickReplySend } from "@sigo/terminals/contract";

import { keyInput, keysInput } from "../conversations/chat-request.ts";

/** What an agent that needs you asks, as far as it can be read. */
export interface EntryQuestion {
  readonly prompt: ChatPrompt;
  /** Names the exact question with its options; absent when it can only be answered in the terminal. */
  readonly identity: string | undefined;
}

/** Inbox's own words for the request, which can be the same for two questions. */
export function saidOf({ message, title }: Pick<InboxEntry, "message" | "title">): string {
  return message ?? title;
}

export function replyInput(keys: readonly string[]): QuickReplySend | undefined {
  return keys.length === 1 && keys[0] !== undefined ? keyInput(keys[0]) : keysInput(keys);
}

/** Every option has its words and can be sent (rule A4). */
function answerable(prompt: ChatPrompt): boolean {
  const lists = prompt.questions?.map(({ options }) => options) ?? [prompt.options ?? []];
  return lists.every(
    (options) =>
      options.some(({ opensTerminal }) => !opensTerminal) &&
      options.every(
        ({ key, keys, text, opensTerminal }) =>
          text.trim() !== "" && (opensTerminal || replyInput(keys ?? [key]) !== undefined),
      ),
  );
}

/** The question from what the computer read on the screen, else from the agent's conversation. */
export function entryQuestion(
  entry: InboxEntry,
  conversation: readonly ConversationEntry[] | undefined,
): EntryQuestion {
  const prompt = chatPrompt(conversation, {
    ...entry,
    ...(entry.request && { blockedAt: entry.request.blockedAt }),
  });
  return { prompt, identity: answerable(prompt) ? promptIdentity(prompt) : undefined };
}
