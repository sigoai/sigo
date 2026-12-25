import type { ChatSnapshot, ChatTerminal } from "@sigo/conversations/client";
import { createStore } from "@sigo/state";
import type { TerminalReference } from "@sigo/terminals/contract";

export function terminalKey({ environmentId, coreId, terminalId }: TerminalReference): string {
  return JSON.stringify([environmentId, coreId, terminalId]);
}

/** Follows the status of the Chat views whose agents wait: it says what they ask, and who answered. */
export function createQuestionReader(
  chatOf: (reference: TerminalReference) => ChatTerminal | undefined,
) {
  const store = createStore((): { readonly chats: ReadonlyMap<string, ChatSnapshot> } => ({
    chats: new Map(),
  }));
  const followed = new Map<string, () => void>();

  function put(key: string, snapshot: ChatSnapshot | undefined) {
    const chats = new Map(store.getState().chats);
    if (snapshot) chats.set(key, snapshot);
    else chats.delete(key);
    store.setState({ chats });
  }

  return {
    store,
    /** Follows exactly these agents from now on. */
    follow(references: readonly TerminalReference[]) {
      const wanted = new Map(references.map((reference) => [terminalKey(reference), reference]));
      for (const [key, stop] of followed) {
        if (wanted.has(key)) continue;
        followed.delete(key);
        stop();
        put(key, undefined);
      }
      for (const [key, reference] of wanted) {
        const chat = followed.has(key) ? undefined : chatOf(reference);
        if (!chat) continue;
        const unsubscribe = chat.store.subscribe((snapshot) => put(key, snapshot));
        const unwatch = chat.watch(0);
        put(key, chat.store.getState());
        followed.set(key, () => {
          unsubscribe();
          unwatch();
        });
      }
    },
  };
}
