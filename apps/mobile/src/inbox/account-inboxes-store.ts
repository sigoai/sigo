import { createStore } from "@sigo/state";

import type { ComputerInbox } from "./account-inbox-feed.ts";

// Live read-only mirror of the signed-in account's Inbox streams, so pushed detail screens (IOSSpaceDetail) can read
// per-pane agent status and durations without forcing the navigation shell to re-render on every Inbox tick (ADR-0042).
export const accountInboxesStore = createStore<readonly ComputerInbox[]>(() => [], {
  register: true,
});
