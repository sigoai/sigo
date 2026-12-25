import { offlineSnapshotTtl } from "@sigo/state";
import { useEffect, useState } from "react";

import type { ConversationDisplayCache, ConversationState } from "../client.ts";
import type { ConversationEntry } from "../contract.ts";
import {
  conversationDisplaySnapshotSchema,
  type ConversationDisplaySnapshot,
} from "../offline-display.ts";

/** A display-only copy: what was read before the connection was lost, else the saved snapshot; interactive resume continues to use the authenticated client. */
export function useOfflineConversation(
  state: ConversationState,
  cache: ConversationDisplayCache | undefined,
  signal?: AbortSignal,
): readonly ConversationEntry[] | undefined {
  const [cached, setCached] = useState<{
    cache: ConversationDisplayCache;
    value: ConversationDisplaySnapshot;
  }>();
  useEffect(() => {
    if (!cache || signal?.aborted) return;
    let current = true;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      current = false;
      setCached(undefined);
    };
    signal?.addEventListener("abort", stop, { once: true });
    void cache.read().then((record) => {
      if (!current) return;
      const parsed = conversationDisplaySnapshotSchema.safeParse(record?.value);
      if (parsed.success) {
        setCached({ cache, value: parsed.data });
        if (record?.savedAt !== undefined)
          expiry = setTimeout(stop, Math.max(0, record.savedAt + offlineSnapshotTtl - Date.now()));
      }
    });
    return () => {
      current = false;
      clearTimeout(expiry);
      signal?.removeEventListener("abort", stop);
    };
  }, [cache, signal]);

  if (state.status === "open" && state.offline && !signal?.aborted) return state.entries;
  if (
    state.status === "open" ||
    state.status === "notStarted" ||
    signal?.aborted ||
    (state.status === "closed" && state.reason === "access_revoked")
  )
    return undefined;
  if (cached && cached.cache === cache) return cached.value.entries;
  return undefined;
}
