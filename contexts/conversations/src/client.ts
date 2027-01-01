import {
  ChatTerminal,
  type ChatTerminalOptions,
  type ChatTerminalRef,
} from "./client/chat-terminal.ts";

export { applyChatUpdate, prependOlderRows, type ChatState } from "./client/chat-state.ts";
export {
  dayLabel,
  elapsed,
  limitUpdatedNote,
  limitWindowNote,
  timeOfDay,
} from "./client/chat-words.ts";
export {
  ChatTerminal,
  SENT_ROWS,
  startsWork,
  withTextBack,
  type ChatAnswer,
  type ChatCommandList,
  type ChatConnection,
  type ChatDetails,
  type ChatMessage,
  type ChatSent,
  type ChatSnapshot,
  type ChatTerminalOptions,
  type ChatTerminalRef,
} from "./client/chat-terminal.ts";

export {
  readPastDetail,
  readPastRows,
  type PastConversationRef,
  type PastRows,
} from "./client/past-conversation.ts";

/** The Chat views of one computer connection. */
export interface ChatClient {
  /** The same object for the same terminal, so a view opened again shows its last rows at once. */
  terminal(ref: ChatTerminalRef): ChatTerminal;
  dispose(): void;
}

/** How many closed Chat views keep their rows in memory. */
const KEPT = 20;

export function createChatClient(options: ChatTerminalOptions): ChatClient {
  const terminals = new Map<string, ChatTerminal>();
  return {
    terminal(ref) {
      const key = `${ref.coreId}/${ref.terminalId}`;
      const chat = terminals.get(key) ?? new ChatTerminal(ref, options);
      // The most recently opened last, so the first one nobody watches is the one to forget.
      terminals.delete(key);
      terminals.set(key, chat);
      if (terminals.size > KEPT) {
        const oldest = [...terminals].find(([, other]) => !other.watched && other !== chat);
        if (oldest) terminals.delete(oldest[0]);
      }
      return chat;
    },
    dispose() {
      for (const chat of terminals.values()) chat.dispose();
      terminals.clear();
    },
  };
}
