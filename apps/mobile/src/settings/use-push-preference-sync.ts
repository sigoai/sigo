import { useEffect, useRef } from "react";
import { AppState } from "react-native";

import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { syncPushPreference } from "../push-notifications.ts";
import { flushPreferencePending } from "./push-preference-sync.ts";

/**
 * When a computer connects, register this phone with it once per launch if the system allows notifications, and backfill
 * "Done - notify only when away from computer" if it missed the toggle change. Never asks for the permission.
 * Failed computers stay pending to retry on the next connection change; errors are ignored here as Settings surfaces sync failures on toggle.
 */
export function usePushPreferenceSync(service: URL, inboxes: readonly ComputerInbox[]) {
  const registered = useRef(new Set<string>());
  const connected = inboxes
    .filter((inbox) => inbox.connected)
    .map((inbox) => inbox.computer.id)
    .sort()
    .join("\n");
  useEffect(() => {
    if (connected === "") return;
    const controller = new AbortController();
    const { signal } = controller;
    const ids = connected.split("\n");
    const register = async () => {
      for (const id of ids) {
        const key = `${service.origin} ${id}`;
        if (registered.current.has(key)) continue;
        // One computer that fails must not keep the next one from being registered.
        if (await syncPushPreference(service, [id], signal).catch(() => false))
          registered.current.add(key);
      }
    };
    void register();
    flushPreferencePending(service, ids, signal, (due) =>
      syncPushPreference(service, due, signal),
    ).catch(() => undefined);
    // Notifications may have been allowed in the system's Settings meanwhile.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void register();
    });
    return () => {
      subscription.remove();
      controller.abort();
    };
  }, [service, connected]);
}
