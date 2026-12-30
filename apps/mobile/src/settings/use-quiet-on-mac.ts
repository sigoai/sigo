import { useEffect, useState } from "react";

import type { Computer } from "../account/use-computers.ts";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { syncPushPreference } from "../push-notifications.ts";
import { setPreference, usePreferences } from "./preferences.ts";
import { flushPreferencePending, markPreferencePending } from "./push-preference-sync.ts";

/** `Stay quiet while I use my Mac`: kept on the phone and told to every computer of the account. */
export function useQuietOnMac(
  service: URL,
  computers: readonly Computer[] | undefined,
  inboxes: readonly ComputerInbox[],
) {
  const { doneOnlyWhenAway } = usePreferences();
  const [failed, setFailed] = useState(false);
  const [syncing, setSyncing] = useState<AbortController>();
  useEffect(() => () => syncing?.abort(), [syncing]);

  async function change(on: boolean) {
    syncing?.abort();
    const controller = new AbortController();
    setSyncing(controller);
    setFailed(false);
    const online = inboxes.filter(({ connected }) => connected).map(({ computer }) => computer.id);
    const all = (computers ?? inboxes.map(({ computer }) => computer)).map(({ id }) => id);
    try {
      await setPreference("doneOnlyWhenAway", on);
      // Every computer is marked first, then those online are told; usePushPreferenceSync tells the others when they reconnect.
      await markPreferencePending(service, all);
      await flushPreferencePending(service, online, controller.signal, (ids, signal) =>
        syncPushPreference(service, ids, signal),
      );
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setSyncing(undefined);
    }
  }

  return { quiet: doneOnlyWhenAway, failed, change };
}
