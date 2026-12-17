import { parseLayoutViews, type LayoutView } from "@sigo/layout/client";
import type { TopicCursor } from "@sigo/relay/contract";
import { offlineSnapshotMatches } from "@sigo/state";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { LAYOUTS_TOPIC } from "../environment/channel-port.ts";
import { type EnvironmentClient } from "../environment/environment-api.ts";
import { webOfflineSnapshot } from "../security/offline-snapshot.ts";
import { layoutKey, layoutLiveKey, layoutSnapshotTopic } from "./layout-keys.ts";
import { mergeLayoutView } from "./layout-prediction.ts";

/** Layout stream reconnect interval: starts fast then backs off up to 10 s; rendered layouts stay available while push is down. */
const LIVE_RETRY_MIN_MS = 500;
const LIVE_RETRY_MAX_MS = 10_000;

export function useLayoutPushAvailable(client: EnvironmentClient | undefined, coreId: string) {
  return (
    useQuery<boolean>({ queryKey: layoutLiveKey(client, coreId), queryFn: skipToken }).data === true
  );
}

/** Subscribe to all requested cores over one metadata stream. */
export function useLayoutLiveBatch(
  client: EnvironmentClient | undefined,
  coreIds: readonly string[],
  /** False when computer is offline or machine target is disconnected: skip push and re-attach on recovery (SIGO-195 review A5). */
  enabled = true,
  snapshotCoreIds: readonly string[] = coreIds,
): void {
  const streaming = enabled;
  const queryClient = useQueryClient();
  const coreKey = Array.from(new Set(coreIds.filter(Boolean)))
    .sort()
    .join("\0");

  const snapshotTopic = snapshotCoreIds.some(Boolean)
    ? layoutSnapshotTopic(snapshotCoreIds)
    : undefined;
  useEffect(() => {
    if (!client || !snapshotTopic) return;
    const snapshot = webOfflineSnapshot(client.access, snapshotTopic, 512 * 1024);
    const lifetime = new AbortController();
    void snapshot
      ?.read()
      .then((cached) => {
        if (!cached || lifetime.signal.aborted || client.access?.signal.aborted) return;
        for (const [id, view] of Object.entries(parseLayoutViews(cached.value)))
          queryClient.setQueryData<LayoutView>(layoutKey(client, id), (current) => current ?? view);
      })
      .catch(() => {});
    return () => lifetime.abort();
  }, [client, snapshotTopic, queryClient]);

  useEffect(() => {
    const targets = coreKey ? coreKey.split("\0") : [];
    const firstTarget = targets[0];
    if (!client || !streaming || !firstTarget || client.access?.signal.aborted) return;
    const activeClient = client;
    const snapshot = webOfflineSnapshot(client.access, "layout:" + coreKey, 512 * 1024);
    let seed: { cursor: TopicCursor; value: unknown } | undefined;
    const setLive = (targetCoreId: string, value: boolean) => {
      if (!activeClient.access?.signal.aborted)
        queryClient.setQueryData(layoutLiveKey(activeClient, targetCoreId), value);
    };
    const setAllLive = (value: boolean) => {
      for (const targetCoreId of targets) setLive(targetCoreId, value);
    };
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      controller.abort();
      clearTimeout(timer);
    };
    activeClient.access?.signal.addEventListener("abort", stop, { once: true });
    let attempt = 0;

    async function connect() {
      try {
        if (!seed && snapshot) {
          const cached = await snapshot.read();
          if (cached?.cursor) seed = { cursor: cached.cursor, value: cached.value };
        }
        controller.signal.throwIfAborted();
        for await (const state of activeClient.topic(
          { method: LAYOUTS_TOPIC, params: { coreIds: targets } },
          controller.signal,
          seed,
        )) {
          if (!state.live) {
            setAllLive(false);
            continue;
          }
          const layouts = parseLayoutViews(state.value);
          if (state.cursor) {
            seed = { cursor: state.cursor, value: state.value };
            snapshot?.save(
              layouts,
              offlineSnapshotMatches(layouts, state.value) ? state.cursor : undefined,
            );
          }
          if (controller.signal.aborted) return;
          attempt = 0;
          for (const target of targets) {
            const layout = layouts[target];
            setLive(target, layout !== undefined);
            if (layout)
              queryClient.setQueryData<LayoutView>(layoutKey(activeClient, target), (current) =>
                mergeLayoutView(current, layout),
              );
          }
        }
        throw new Error("Layout stream ended.");
      } catch {
        // A closed subscription and a refused one both retry with backoff.
        if (controller.signal.aborted) return;
        setAllLive(false);
      }
      const delay = Math.min(LIVE_RETRY_MIN_MS * 2 ** attempt, LIVE_RETRY_MAX_MS);
      attempt += 1;
      timer = setTimeout(() => void connect(), delay);
    }

    void connect();
    return () => {
      activeClient.access?.signal.removeEventListener("abort", stop);
      stop();
      setAllLive(false);
    };
  }, [client, coreKey, streaming, queryClient]);
}

/**
 * Subscribe to layout changes for one core on this computer (SIGO-196): receives the current snapshot first, then writes external or remote edits
 * into the layout cache and catches up after a transport interruption.
 */
export function useLayoutLive(
  client: EnvironmentClient | undefined,
  coreId: string,
  /** False when computer is offline or machine target is disconnected: skip push and re-attach on recovery (SIGO-195 review A5). */
  enabled = true,
) {
  const streaming = enabled;
  useLayoutLiveBatch(client, coreId ? [coreId] : [], enabled);
  /** Received at least one pushed snapshot: pages use this to check whether push is truly connected (for tests and collapsed-state diagnostics). */
  const live = useLayoutPushAvailable(client, coreId);
  // Disabled cores do not report "push connected"; wait for the first snapshot before flipping true on re-enable.
  return streaming && live;
}
