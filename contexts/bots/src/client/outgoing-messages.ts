import { createStore, type StoreApi } from "@sigo/state";

import { outgoingMessagesSchema, type NotSentReason, type OutgoingMessage } from "../contract.ts";

/** Where a device keeps the messages of one Bot, so that a reload or the end of the app loses none. */
export interface OutgoingStorage {
  readonly read: () => string | null;
  /** Throws when it does not keep them. */
  readonly write: (raw: string) => void;
  readonly remove: () => void;
  /** Another window of this device wrote them. */
  readonly subscribe?: ((listener: () => void) => () => void) | undefined;
  /**
   * Runs `work` while no other window runs something under the same name. Answers false, without running it, when one
   * does. A window that closes gives its name free. Left out where the app has one window only.
   */
  readonly alone?: ((name: string, work: () => Promise<void>) => Promise<boolean>) | undefined;
}

export interface OutgoingState {
  readonly messages: readonly OutgoingMessage[];
  /** Those that this device had no room for. They are gone when this window closes. */
  readonly unsaved: ReadonlySet<string>;
}

/** The messages to one Bot that its computer has not confirmed. */
export interface OutgoingMessages {
  readonly store: Pick<StoreApi<OutgoingState>, "getState" | "getInitialState" | "subscribe">;
  readonly add: (message: OutgoingMessage) => void;
  /** Moves one on. Nothing happens when it is not there any more. */
  readonly progress: (operationId: string, next: OutgoingMessage["progress"]) => void;
  readonly failed: (operationId: string, why: NotSentReason) => void;
  /** The computer has it as this item, so what was written after it stands below that. */
  readonly arrived: (
    operationId: string,
    item: { readonly seq: number; readonly conversationId: string },
  ) => void;
  /** Tells when the first message of a conversation arrived, which opened it. Answers how to stop. */
  readonly onOpened: (listener: (conversationId: string) => void) => () => void;
  readonly remove: (operationId: string) => void;
  /** Its owner said at `now` that they want it, with these words. Answers whether it was still possible. */
  readonly want: (operationId: string, now: number, text?: string) => boolean;
  /** Its owner took it back. Answers whether it was still possible. */
  readonly cancel: (operationId: string) => boolean;
  /** Its owner wants it after all. */
  readonly restore: (operationId: string) => boolean;
  /** Forgets what was canceled in a conversation. */
  readonly settle: (conversationId: string) => void;
  /** Its owner left the conversation: nothing is changed or undone there any more, and everything may go. */
  readonly leave: (conversationId: string) => void;
  /** The next message of a conversation that goes or is looked for. None while the one whose turn it is is changed. */
  readonly next: (conversationId: string) => OutgoingMessage | undefined;
  /**
   * Its owner changes it, so neither it nor what follows goes from any window until `release`. Answers whether it was
   * still possible.
   */
  readonly hold: (operationId: string) => Promise<boolean>;
  readonly release: (operationId: string) => void;
  /**
   * Runs `work` while nobody else, here or in another window, sends messages of this conversation or changes one.
   * Answers false, without running it, when somebody does.
   */
  readonly alone: (conversationId: string, work: () => Promise<void>) => Promise<boolean>;
  /** This device may no longer keep them. What is still on its way is not kept either. */
  readonly forget: () => void;
}

type Change = (messages: readonly OutgoingMessage[]) => readonly OutgoingMessage[];

const NOTHING: ReadonlySet<string> = new Set();

/** How many messages a stored value holds that are gone when it is deleted. */
export function countKept(raw: string | null): number {
  return parse(raw).filter((message) => !isCanceled(message)).length;
}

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

/** It goes, or is looked for, as soon as the computer can be reached. */
export const isUnderWay = ({ progress }: OutgoingMessage): boolean =>
  progress.state !== "not_sent" && progress.state !== "canceled";

const isCanceled = ({ progress: { state } }: OutgoingMessage) => state === "canceled";

/** It is certain that the computer does not have it. */
const isHere = ({ progress }: OutgoingMessage) =>
  progress.state === "waiting" || progress.state === "not_sent";

export function createOutgoingMessages(storage?: OutgoingStorage): OutgoingMessages {
  /** The conversations in which this window sends now. */
  const busy = new Set<string>();
  /** The messages that are changed in this window, by their conversation. */
  const held = new Map<string, string>();
  /** The conversations that no other window may send or change in, while somebody here uses them. */
  const owned = new Map<
    string,
    { users: number; end?: () => void; readonly mine: Promise<boolean> }
  >();
  /** When this window is out of a conversation again. The device gives the name back later than it was freed. */
  const leaving = new Map<string, Promise<void>>();
  /** What is over, for a device that refuses to delete it: it must not be sent once more. */
  const over = new Set<string>();
  const listeners = new Set<(conversationId: string) => void>();
  let closed = false;
  const store = createStore<OutgoingState>(() => ({ messages: kept() ?? [], unsaved: NOTHING }));
  storage?.subscribe?.(() => {
    if (!closed) store.setState({ ...store.getState(), messages: all() }, true);
  });

  /** Undefined where nothing can be kept. */
  function kept(): readonly OutgoingMessage[] | undefined {
    if (!storage) return undefined;
    try {
      return parse(storage.read()).filter(({ operationId }) => !over.has(operationId));
    } catch {
      return undefined;
    }
  }

  /** What is kept, which another window may have changed, and what only this window has. */
  function all(): readonly OutgoingMessage[] {
    const { messages, unsaved } = store.getState();
    const there = kept();
    if (!there) return messages;
    if (unsaved.size === 0) return there;
    const mine = messages.filter(({ operationId }) => unsaved.has(operationId));
    const ids = new Set(mine.map(({ operationId }) => operationId));
    return [...there.filter(({ operationId }) => !ids.has(operationId)), ...mine];
  }

  function change(next: Change) {
    if (closed) return;
    const messages = next(all());
    let unsaved = NOTHING;
    try {
      if (messages.length > 0) storage?.write(JSON.stringify(messages));
      else storage?.remove();
    } catch {
      // Without room on this device they are shown and sent all the same, and their line says that they are not kept.
      const there = new Set(kept()?.map((message) => JSON.stringify(message)));
      unsaved = new Set(
        messages.flatMap((message) =>
          there.has(JSON.stringify(message)) ? [] : [message.operationId],
        ),
      );
    }
    store.setState({ messages, unsaved }, true);
  }

  /** Changes one message if `may` allows it, as it is now and not as it was drawn. */
  function update(
    operationId: string,
    may: (message: OutgoingMessage) => boolean,
    next: (message: OutgoingMessage) => OutgoingMessage,
  ): boolean {
    const message = all().find((each) => each.operationId === operationId);
    if (closed || !message || !may(message)) return false;
    change((messages) =>
      messages.map((each) => (each.operationId === operationId ? next(each) : each)),
    );
    return true;
  }
  // What was canceled before this window opened can no longer be undone.
  if (all().some(isCanceled)) change((messages) => messages.filter((each) => !isCanceled(each)));

  const progress = (operationId: string, to: OutgoingMessage["progress"]) =>
    void update(
      operationId,
      () => true,
      (message) => ({ ...message, progress: to }),
    );

  /** Keeps other windows out of a conversation until `free`. Answers false when one of them is in it. */
  async function own(conversationId: string): Promise<boolean> {
    const before = owned.get(conversationId);
    if (before) {
      before.users += 1;
      return before.mine;
    }
    const use: { users: number; end?: () => void } = { users: 1 };
    const last = leaving.get(conversationId);
    const mine = new Promise<boolean>((resolve) => {
      const { alone: enter } = storage ?? {};
      if (!enter) return resolve(true);
      const untilFree = () =>
        new Promise<void>((end) => {
          // Everybody here may have left before it was given.
          if (use.users === 0) end();
          else use.end = end;
          resolve(true);
        });
      const left = Promise.resolve(last)
        .then(() => enter(conversationId, untilFree))
        .then(resolve, () => resolve(false));
      leaving.set(conversationId, left);
    });
    owned.set(conversationId, Object.assign(use, { mine }));
    return mine;
  }

  function free(conversationId: string) {
    const use = owned.get(conversationId);
    if (!use || --use.users > 0) return;
    owned.delete(conversationId);
    use.end?.();
  }

  async function alone(conversationId: string, work: () => Promise<void>): Promise<boolean> {
    if (busy.has(conversationId)) return false;
    busy.add(conversationId);
    try {
      if (!(await own(conversationId))) return false;
      await work();
      return true;
    } finally {
      free(conversationId);
      busy.delete(conversationId);
    }
  }

  function release(operationId: string) {
    const conversationId = held.get(operationId);
    if (conversationId === undefined) return;
    held.delete(operationId);
    free(conversationId);
  }

  function settle(conversationId: string) {
    const isOver = (message: OutgoingMessage) =>
      message.conversationId === conversationId && isCanceled(message);
    if (all().some(isOver)) change((messages) => messages.filter((message) => !isOver(message)));
  }

  return {
    store,
    add: (message) => change((messages) => [...messages, message]),
    progress,
    failed: (operationId, why) => progress(operationId, { state: "not_sent", why }),
    arrived(operationId, { seq, conversationId: opened }) {
      const message = all().find((each) => each.operationId === operationId);
      change((messages) => {
        const index = messages.findIndex((message) => message.operationId === operationId);
        const conversationId = messages[index]?.conversationId;
        return messages.flatMap((message, at) => {
          if (at === index) return [];
          const below = index >= 0 && at > index && message.conversationId === conversationId;
          // The first message opened the conversation for those after it.
          return below
            ? {
                ...message,
                conversationId: opened,
                opensConversation: false,
                afterSeq: Math.max(message.afterSeq, seq),
              }
            : message;
        });
      });
      over.add(operationId);
      if (message?.opensConversation) for (const listener of listeners) listener(opened);
    },
    onOpened(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    remove(operationId) {
      over.add(operationId);
      change((messages) => messages.filter((message) => message.operationId !== operationId));
    },
    want: (operationId, now, text) =>
      update(operationId, isHere, (message) => ({
        ...message,
        text: text ?? message.text,
        wantedAt: now,
        progress: { state: "waiting" },
      })),
    cancel: (operationId) =>
      update(operationId, isHere, (message) => ({ ...message, progress: { state: "canceled" } })),
    restore: (operationId) =>
      update(
        operationId,
        isCanceled,
        // Its age stays: an old one still asks.
        (message) => ({ ...message, progress: { state: "waiting" } }),
      ),
    settle,
    leave(conversationId) {
      settle(conversationId);
      for (const [operationId, where] of held) if (where === conversationId) release(operationId);
    },
    next(conversationId) {
      const message = all().find(
        (each) => each.conversationId === conversationId && isUnderWay(each),
      );
      return message && !held.has(message.operationId) ? message : undefined;
    },
    async hold(operationId) {
      const message = all().find((each) => each.operationId === operationId);
      if (closed || !message || !isHere(message)) return false;
      const { conversationId } = message;
      if (held.has(operationId)) return true;
      held.set(operationId, conversationId);
      if (await own(conversationId)) return true;
      release(operationId);
      return false;
    },
    release,
    alone,
    forget() {
      change(() => []);
      closed = true;
      for (const operationId of held.keys()) release(operationId);
    },
  };
}
