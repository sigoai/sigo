import { useEffect } from "react";

import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { syncPushPreference } from "../push-notifications.ts";
import { flushPreferencePending } from "./push-preference-sync.ts";

/**
 * When a computer connects, backfill "Done - notify only when away from computer" if it missed the toggle change.
 * Failed computers stay pending to retry on the next connection change; errors are ignored here as Settings surfaces sync failures on toggle.
 */
export function usePushPreferenceSync(service: URL, inboxes: readonly ComputerInbox[]) {
  const connected = inboxes
    .filter((inbox) => inbox.connected)
    .map((inbox) => inbox.computer.id)
    .sort()
    .join("\n");
  useEffect(() => {
    if (connected === "") return;
    const controller = new AbortController();
    flushPreferencePending(service, connected.split("\n"), controller.signal, (ids, signal) =>
      syncPushPreference(service, ids, signal),
    ).catch(() => undefined);
    return () => controller.abort();
  }, [service, connected]);
}
