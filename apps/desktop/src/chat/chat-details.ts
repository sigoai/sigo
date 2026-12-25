import { type Accessor, effect, signal } from "nsh";

import type { ChatDetail } from "./chat-state.ts";

/** What is open in a conversation, and what is behind it. Kept here, because list cells come and go. */
export interface ChatDetails {
  readonly isOpen: (id: string) => boolean;
  readonly toggle: (id: string) => void;
  /** Whether all lines of an open detail show. */
  readonly isWhole: (id: string) => boolean;
  readonly showWhole: (id: string) => void;
  /** Undefined while it is on its way, null when it did not load. */
  readonly detail: (id: string) => ChatDetail | null | undefined;
  /** Everything that was read; another object once more arrives. */
  readonly found: Accessor<ReadonlyMap<string, ChatDetail | null>>;
  /** Reads what is behind `id`, again once `version` is another one. What was there stays meanwhile. */
  readonly read: (id: string, version: string) => void;
  readonly retry: (id: string) => void;
}

export function createChatDetails(
  load: (id: string) => Promise<ChatDetail | null>,
  conversation: Accessor<string>,
): ChatDetails {
  const open = signal<ReadonlySet<string>>(new Set());
  const whole = signal<ReadonlySet<string>>(new Set());
  const found = signal<ReadonlyMap<string, ChatDetail | null>>(new Map());
  /** What each row said when it was read last. */
  const asked = new Map<string, string>();

  // Another conversation has none of these rows.
  effect(() => {
    conversation();
    return () => {
      asked.clear();
      open.set(new Set());
      whole.set(new Set());
      found.set(new Map());
    };
  });

  const read = (id: string, version: string) => {
    if (asked.get(id) === version) return;
    asked.set(id, version);
    void load(id)
      .catch(() => null)
      .then((detail) => {
        // Its conversation is gone, or it was read again since.
        if (asked.get(id) === version) found.update((all) => new Map(all).set(id, detail));
      });
  };

  return {
    isOpen: (id) => open().has(id),
    toggle: (id) =>
      open.update((all) => {
        const next = new Set(all);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    isWhole: (id) => whole().has(id),
    showWhole: (id) => whole.update((all) => new Set(all).add(id)),
    detail: (id) => found().get(id),
    found,
    read,
    retry: (id) => {
      const version = asked.get(id);
      if (version === undefined) return;
      asked.delete(id);
      found.update((all) => new Map([...all].filter(([one]) => one !== id)));
      read(id, version);
    },
  };
}
