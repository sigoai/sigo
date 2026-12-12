import type { InboxSource } from "@sigo/notifications/server";

import { cachedName, localAgentCacheFile, maxCachedNames, writeCliCache } from "./cli-cache.ts";

export function cacheLocalAgents(
  stateDirectory: string,
  inbox: InboxSource,
  signal: AbortSignal,
): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = inbox.subscribe(() => {
    if (timer) return;
    // Coalesce bursts of core events before writing to the private state directory.
    timer = setTimeout(() => {
      timer = undefined;
      const snapshot = inbox.current();
      // A lost core can leave the last known catalog useful for offline reads.
      if (!snapshot) return;
      const agents = snapshot.inbox.entries
        .filter(({ state }) => state !== null)
        .slice(0, maxCachedNames)
        .flatMap(({ title, state, group }) => {
          const name = cachedName.safeParse(title).data;
          return name ? [{ name, needsYou: state === "blocked" && group === "attention" }] : [];
        });
      try {
        writeCliCache(stateDirectory, localAgentCacheFile, { observedAt: Date.now(), agents });
      } catch {
        // Cache availability must not interfere with the live Inbox.
      }
    }, 50);
    timer.unref();
  });
  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(timer);
      unsubscribe();
    },
    { once: true },
  );
}
