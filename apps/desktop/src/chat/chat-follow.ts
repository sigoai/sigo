import { type Accessor, computed, type ListRef, signal, type ViewRef } from "nsh";

import type { ChatRow } from "./chat-state.ts";

/** How far from the end still counts as reading the latest rows; the list follows its end within it. */
export const FOLLOW_SLACK = 40;

/** The list stays at the end of the conversation until the person leaves it (decision 0091). */
export interface ChatFollow {
  /** Rows that came since the person left the end. */
  readonly unseen: Accessor<number>;
  readonly list: (list: ListRef) => void;
  readonly tail: (tail: ViewRef) => void;
  readonly onScroll: (event: {
    readonly offset: { readonly y: number };
    readonly contentSize: { readonly height: number };
    readonly size: { readonly height: number };
  }) => void;
  readonly toEnd: (animated: boolean) => void;
  /** The room at the end changed: whoever is at the end stays there. */
  readonly settle: () => void;
  /** The person opens a row: it stays under the pointer instead of being pushed up. */
  readonly open: () => void;
  /** What is behind an open row arrived, which must not push it up either. */
  readonly grow: () => void;
}

export function createChatFollow(rows: Accessor<readonly ChatRow[]>): ChatFollow {
  let list: ListRef | undefined;
  let tail: ViewRef | undefined;
  const following = signal(true);
  /** The last row there was when the person left the end. */
  const seenId = signal("");
  let lastTop = 0;

  const leave = () => {
    if (!following()) return;
    seenId.set(rows().at(-1)?.id ?? "");
    following.set(false);
  };
  // A list keeps its place while something in it is laid out under an animation of its own.
  const keepPlace = () => tail?.animateLayout({ type: "linear", duration: 0 });
  return {
    unseen: computed(() => {
      if (following()) return 0;
      const seen = rows().findIndex(({ id }) => id === seenId());
      return seen < 0 ? 0 : rows().length - 1 - seen;
    }),
    list: (ref) => {
      list = ref;
    },
    tail: (ref) => {
      tail = ref;
    },
    onScroll: ({ offset, contentSize, size }) => {
      const moved = offset.y - lastTop;
      lastTop = offset.y;
      // Rows that grow move the end away, which is not the person leaving it.
      if (moved === 0) return;
      if (contentSize.height - (offset.y + size.height) <= FOLLOW_SLACK) following.set(true);
      else if (moved < 0) leave();
    },
    toEnd: (animated) => {
      following.set(true);
      list?.scrollToEnd({ animated });
    },
    settle: () => {
      if (following()) list?.scrollToEnd({ animated: false });
    },
    open: () => {
      leave();
      keepPlace();
    },
    grow: () => {
      if (!following()) keepPlace();
    },
  };
}
