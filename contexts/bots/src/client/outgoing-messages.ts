import { createStore, type StoreApi } from "@sigo/state";

import { outgoingMessagesSchema, type NotSentReason, type OutgoingMessage } from "../contract.ts";

/** Where a device keeps the messages of one Bot, so that a reload or the end of the app loses none. */
export interface OutgoingStorage {
  readonly read: () => string | null;
  readonly write: (raw: string) => void;
  readonly remove: () => void;
  /** Another window of this device wrote them. */
  readonly subscribe?: ((listener: () => void) => () => void) | undefined;
}

/** The messages to one Bot that its computer has not confirmed. */
export interface OutgoingMessages {
  readonly store: Pick<
    StoreApi<readonly OutgoingMessage[]>,
    "getState" | "getInitialState" | "subscribe"
  >;
  readonly add: (message: OutgoingMessage) => void;
  /** A try begins, and this window makes it. */
  readonly sending: (operationId: string) => void;
  readonly failed: (operationId: string, why: NotSentReason) => void;
  /** The computer has it as this item, so what was written after it stands below that. */
  readonly arrived: (operationId: string, seq: number) => void;
  /** The owner took it back. */
  readonly remove: (operationId: string) => void;
  /** Whether this window is sending it now. Otherwise nobody here learns how the try ended. */
  readonly isSending: (operationId: string) => boolean;
  /** This device may no longer keep them. What is still on its way is not kept either. */
  readonly forget: () => void;
}

type Change = (messages: readonly OutgoingMessage[]) => readonly OutgoingMessage[];

function parse(raw: string | null): readonly OutgoingMessage[] {
  if (raw === null) return [];
  try {
    const parsed = outgoingMessagesSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    // What cannot be read cannot be sent either.
    return [];
  }
}

export function createOutgoingMessages(storage?: OutgoingStorage): OutgoingMessages {
  const mine = new Set<string>();
  let closed = false;
  function kept(): readonly OutgoingMessage[] {
    try {
      return parse(storage?.read() ?? null);
    } catch {
      // Storage that cannot be read has nothing to show.
      return [];
    }
  }
  const store = createStore<readonly OutgoingMessage[]>(kept);
  storage?.subscribe?.(() => {
    if (!closed) store.setState(kept(), true);
  });

  /** The same change on what is shown and on what is kept: another window may have added to the latter. */
  function change(next: Change) {
    if (closed) return;
    store.setState(next, true);
    try {
      const rest = next(kept());
      if (rest.length > 0) storage?.write(JSON.stringify(rest));
      else storage?.remove();
    } catch {
      // Without room on this device the message is shown and sent all the same. Only a reload forgets it.
    }
  }
  const progress = (operationId: string, next: OutgoingMessage["progress"]) =>
    change((messages) =>
      messages.map((message) =>
        message.operationId === operationId ? { ...message, progress: next } : message,
      ),
    );

  return {
    store,
    add: (message) => change((messages) => [...messages, message]),
    sending(operationId) {
      mine.add(operationId);
      progress(operationId, { state: "sending", since: Date.now() });
    },
    failed(operationId, why) {
      mine.delete(operationId);
      progress(operationId, { state: "not_sent", why });
    },
    arrived(operationId, seq) {
      mine.delete(operationId);
      change((messages) => {
        const index = messages.findIndex((message) => message.operationId === operationId);
        const conversationId = messages[index]?.conversationId;
        return messages.flatMap((message, at) => {
          if (at === index) return [];
          const below = index >= 0 && at > index && message.conversationId === conversationId;
          return below ? { ...message, afterSeq: Math.max(message.afterSeq, seq) } : message;
        });
      });
    },
    remove(operationId) {
      mine.delete(operationId);
      change((messages) => messages.filter((message) => message.operationId !== operationId));
    },
    isSending: (operationId) => mine.has(operationId),
    forget() {
      mine.clear();
      change(() => []);
      closed = true;
    },
  };
}
