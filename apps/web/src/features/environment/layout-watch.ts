import { parseLayoutViews, type LayoutView } from "@sigo/layout/client";
import type { TopicCursor } from "@sigo/relay/contract";
import { offlineSnapshotMatches } from "@sigo/state";
import { queryKeys } from "@sigo/state/react";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { webOfflineSnapshot } from "../security/offline-snapshot.ts";
import { LAYOUTS_TOPIC } from "./channel-port.ts";
import { environmentKey, type EnvironmentClient } from "./environment-api.ts";

// The Spaces of a computer: one subscription for all its cores, kept in the 7-day offline snapshot
// store so that a computer out of reach still shows its places. Following never asks for approval:
// a topic of a computer that the person did not open stays in the background (`environment-api.ts`).

const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 10_000;
const MAX_SNAPSHOT_BYTES = 512 * 1024;

export type ComputerLayouts = Readonly<Record<string, LayoutView>>;

function layoutsKey(client: EnvironmentClient, coreKey: string) {
  return queryKeys.environment(environmentKey(client.target), "layouts", coreKey);
}

function coreKeyOf(coreIds: readonly string[]): string {
  return [...new Set(coreIds)].sort().join("\0");
}

async function follow(
  client: EnvironmentClient,
  coreKey: string,
  signal: AbortSignal,
  publish: (layouts: ComputerLayouts, live: boolean) => void,
): Promise<void> {
  const snapshot = webOfflineSnapshot(client.access, `layout:${coreKey}`, MAX_SNAPSHOT_BYTES);
  let seed: { cursor: TopicCursor; value: unknown } | undefined;
  const cached = await snapshot?.read();
  signal.throwIfAborted();
  if (cached) {
    publish(parseLayoutViews(cached.value), false);
    if (cached.cursor) seed = { cursor: cached.cursor, value: cached.value };
  }
  const target = { method: LAYOUTS_TOPIC, params: { coreIds: coreKey.split("\0") } } as const;
  for (let attempt = 0; ; attempt += 1) {
    try {
      for await (const state of client.topic(target, signal, seed)) {
        if (!state.live || state.value === undefined) continue;
        const layouts = parseLayoutViews(state.value);
        if (state.cursor) {
          seed = { cursor: state.cursor, value: state.value };
          snapshot?.save(
            layouts,
            offlineSnapshotMatches(layouts, state.value) ? state.cursor : undefined,
          );
        }
        attempt = 0;
        publish(layouts, true);
      }
    } catch {
      // A lost or refused subscription is opened again below; the last places stay on screen.
    }
    signal.throwIfAborted();
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(RETRY_MIN_MS * 2 ** attempt, RETRY_MAX_MS)),
    );
    signal.throwIfAborted();
  }
}

/** Keeps the layouts of these cores current for `useComputerLayouts` while mounted. */
export function useFollowLayouts(client: EnvironmentClient, coreIds: readonly string[]): void {
  const queryClient = useQueryClient();
  const coreKey = coreKeyOf(coreIds);
  useEffect(() => {
    if (!coreKey || client.access?.signal.aborted) return;
    const lifetime = new AbortController();
    const signal = client.access
      ? AbortSignal.any([lifetime.signal, client.access.signal])
      : lifetime.signal;
    void follow(client, coreKey, signal, (layouts, live) => {
      if (signal.aborted) return;
      queryClient.setQueryData<ComputerLayouts>(layoutsKey(client, coreKey), (current) =>
        live || !current ? layouts : current,
      );
    }).catch(() => {
      // Only leaving the page or losing access ends it.
    });
    return () => lifetime.abort();
  }, [client, coreKey, queryClient]);
}

/** Layouts by core id: live, or the last ones this browser saw; undefined before the first. */
export function useComputerLayouts(
  client: EnvironmentClient,
  coreIds: readonly string[],
): ComputerLayouts | undefined {
  return useQuery<ComputerLayouts>({
    queryKey: layoutsKey(client, coreKeyOf(coreIds)),
    queryFn: skipToken,
  }).data;
}
