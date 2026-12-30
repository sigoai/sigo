// What a wide screen shows when it starts (rule T12): the first agent that needs you is open beside the list.
import type { InboxEntry } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useRef } from "react";

import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { accountInboxesStore } from "../inbox/account-inboxes-store.ts";
import { reachOf } from "../inbox/terminals-view.ts";
import { waitingBesides } from "../terminal-next.tsx";

/** Who waits first; null when nobody does; undefined while a computer has not answered yet. */
export function firstWaiting(inboxes: readonly ComputerInbox[]): InboxEntry | null | undefined {
  const [first] = waitingBesides(inboxes, undefined);
  if (first) return first;
  const known = inboxes.length > 0 && inboxes.every((inbox) => reachOf(inbox) !== "connecting");
  return known ? null : undefined;
}

/** Opens it once. After that, and as soon as something is open, only the person decides what is. */
export function useOpenFirstWaiting(
  split: boolean,
  hasDetail: boolean,
  open: (entry: InboxEntry) => void,
): void {
  const settled = useRef(false);
  const settle = useEffectEvent(() => {
    if (settled.current) return;
    if (hasDetail) {
      settled.current = true;
      return;
    }
    if (!split) return;
    const first = firstWaiting(accountInboxesStore.getState());
    if (first === undefined) return;
    settled.current = true;
    if (first) open(first);
  });
  useEffect(() => {
    settle();
    return accountInboxesStore.subscribe(() => settle());
  }, [split, hasDetail]);
}
