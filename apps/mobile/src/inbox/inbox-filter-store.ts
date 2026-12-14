import { createStore } from "@sigo/state";

import type { ComputerFilter } from "./inbox-view.ts";

// Chosen Inbox Computer filter for this app session (in memory, not persisted). It lives outside `InboxScreen` because
// the phone tab and the iPad sidebar are different trees: a narrow <-> split resize remounts the Inbox, and the filter
// must survive it like navigation state and drafts do (SIGO-663, decision 0118). A filter naming a Computer that is no
// longer in the Account falls back to all Computers (`effectiveFilter`).
export const inboxFilterStore = createStore<ComputerFilter>(() => ({ kind: "all" }), {
  register: true,
});

/** Chooses the Inbox Computer filter (kept across narrow <-> split remounts). */
export function selectInboxFilter(next: ComputerFilter): void {
  inboxFilterStore.setState(next, true);
}
